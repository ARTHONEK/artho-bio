const LB_USER = encodeURIComponent(process.env.LB_USERNAME || 'artho');
const DISCORD_ID = process.env.DISCORD_USER_ID || '';
const HEADERS = {
  'User-Agent': 'artho-bio/1.0 (https://arthu.ru)'
};

function cleanQueryPart(str) {
  return String(str || '')
    .replace(/\|/g, ' ')
    .replace(/\((?:feat|ft|with)\.?[^)]*\)/gi, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanArtistString(str) {
  return cleanQueryPart(String(str || '').replace(/^by\s+/i, ''));
}

async function findCoverUrl(artist, track) {
  const cleanArtist = cleanArtistString(artist);
  const cleanTrack = cleanQueryPart(track);
  if (!cleanArtist || !cleanTrack) return null;

  const query = encodeURIComponent(`${cleanArtist} ${cleanTrack}`);

  try {
    const dzRes = await fetch(`https://api.deezer.com/search?q=${query}&limit=5`);
    if (dzRes.ok) {
      const dzData = await dzRes.json();
      const items = dzData?.data || [];
      const exact =
        items.find(
          (item) =>
            item.title?.toLowerCase().includes(cleanTrack.toLowerCase()) &&
            item.artist?.name?.toLowerCase().includes(cleanArtist.toLowerCase())
        ) || items[0];

      const dzCover = exact?.album?.cover_medium || exact?.album?.cover;
      if (dzCover) return dzCover;
    }
  } catch {}

  try {
    const itunesRes = await fetch(
      `https://itunes.apple.com/search?term=${query}&entity=song&limit=3`
    );
    if (itunesRes.ok) {
      const itunesData = await itunesRes.json();
      const artwork = itunesData?.results?.[0]?.artworkUrl100;
      if (artwork) {
        return artwork.replace('100x100bb', '300x300bb');
      }
    }
  } catch {}

  return null;
}

function parseLanyardTrack(data) {
  if (!data) return null;

  if (data.listening_to_spotify && data.spotify) {
    return {
      name: data.spotify.song || null,
      artist: data.spotify.artist || null,
      album: data.spotify.album || '',
      directImage: data.spotify.album_art_url || null,
      startedAt: data.spotify.timestamps?.start || null,
      source: 'discord-spotify'
    };
  }

  const musicAct = (data.activities || []).find(
    (act) => act.type === 2 || (act.type === 0 && (act.details || act.state))
  );

  if (!musicAct) return null;

  return {
    name: musicAct.details || musicAct.name || null,
    artist: cleanArtistString(musicAct.state || ''),
    album: musicAct.assets?.large_text || '',
    directImage: null,
    startedAt: musicAct.timestamps?.start || null,
    source: 'discord-activity'
  };
}

export default async function handler(req, res) {
  try {
    const requests = [
      fetch(`https://api.listenbrainz.org/1/user/${LB_USER}/playing-now`, {
        headers: HEADERS
      })
    ];

    if (DISCORD_ID) {
      requests.push(
        fetch(`https://api.lanyard.rest/v1/users/${encodeURIComponent(DISCORD_ID)}`, {
          headers: HEADERS
        })
      );
    }

    const [lbNowSettled, lanyardSettled] = await Promise.allSettled(requests);

    let lbNowTrack = null;
    if (lbNowSettled.status === 'fulfilled') {
      const nowRes = lbNowSettled.value;
      if (nowRes.status === 404 && !DISCORD_ID) {
        return res.status(404).json({ error: `User "${LB_USER}" not found on ListenBrainz` });
      }
      if (nowRes.ok) {
        const nowData = await nowRes.json();
        const listen = nowData?.payload?.listens?.[0];
        if (listen?.track_metadata) {
          const meta = listen.track_metadata;
          const caaMbid = meta.mbid_mapping?.caa_release_mbid || meta.mbid_mapping?.release_mbid;
          lbNowTrack = {
            name: meta.track_name || null,
            artist: meta.artist_name || null,
            album: meta.release_name || '',
            directImage: caaMbid ? `https://coverartarchive.org/release/${caaMbid}/front-250` : null,
            startedAt: null,
            source: 'listenbrainz'
          };
        }
      }
    }

    let discordTrack = null;
    if (lanyardSettled?.status === 'fulfilled' && lanyardSettled.value.ok) {
      const lanyardJson = await lanyardSettled.value.json();
      discordTrack = parseLanyardTrack(lanyardJson?.data);
    }

    // Выбираем активный трек: если играют оба, берём тот, что стартовал позже (если есть timestamps.start), иначе Lanyard/LB
    let activeTrack = null;
    if (lbNowTrack && discordTrack) {
      if (lbNowTrack.startedAt && discordTrack.startedAt) {
        activeTrack = discordTrack.startedAt >= lbNowTrack.startedAt ? discordTrack : lbNowTrack;
      } else {
        activeTrack = discordTrack;
      }
    } else {
      activeTrack = discordTrack || lbNowTrack;
    }

    if (activeTrack) {
      const image =
        activeTrack.directImage ||
        (await findCoverUrl(activeTrack.artist, activeTrack.name)) ||
        'img/music.webp';

      res.setHeader('Cache-Control', 'public, s-maxage=15, stale-while-revalidate=30');
      return res.status(200).json({
        name: activeTrack.name,
        artist: activeTrack.artist,
        album: activeTrack.album,
        image,
        nowplaying: true,
        source: activeTrack.source
      });
    }

    // Если сейчас ничего не играет ни там, ни там — последний трек из ListenBrainz
    const recentRes = await fetch(
      `https://api.listenbrainz.org/1/user/${LB_USER}/listens?count=1`,
      { headers: HEADERS }
    );
    if (!recentRes.ok) {
      return res.status(recentRes.status).json({ error: `ListenBrainz error: ${recentRes.status}` });
    }

    const recentData = await recentRes.json();
    const recentListen = recentData?.payload?.listens?.[0];

    if (!recentListen?.track_metadata) {
      return res.status(200).json({
        name: null,
        artist: null,
        album: null,
        image: 'img/music.webp',
        nowplaying: false
      });
    }

    const meta = recentListen.track_metadata;
    const artistName = meta.artist_name || null;
    const trackName = meta.track_name || null;
    const caaMbid = meta.mbid_mapping?.caa_release_mbid || meta.mbid_mapping?.release_mbid;
    const image = caaMbid
      ? `https://coverartarchive.org/release/${caaMbid}/front-250`
      : (await findCoverUrl(artistName, trackName)) || 'img/music.webp';

    res.setHeader('Cache-Control', 'public, s-maxage=15, stale-while-revalidate=30');
    return res.status(200).json({
      name: trackName,
      artist: artistName,
      album: meta.release_name || '',
      image,
      nowplaying: false,
      source: 'listenbrainz-recent'
    });
  } catch (err) {
    console.error('Parallel music handler error:', err);
    return res.status(500).json({ error: err.message || 'Failed to load track' });
  }
}