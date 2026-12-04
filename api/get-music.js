const LB_USER = encodeURIComponent(process.env.LB_USERNAME || 'artho');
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

async function findCoverUrl(artist, track) {
  const cleanArtist = cleanQueryPart(artist);
  const cleanTrack = cleanQueryPart(track);
  if (!cleanArtist || !cleanTrack) return null;

  const query = encodeURIComponent(`${cleanArtist} ${cleanTrack}`);

  // 1. Deezer Search API (мягкий поиск)
  try {
    const dzRes = await fetch(`https://api.deezer.com/search?q=${query}&limit=5`);
    if (dzRes.ok) {
      const dzData = await dzRes.json();
      const items = dzData?.data || [];
      const exact = items.find(
        (item) =>
          item.title?.toLowerCase().includes(cleanTrack.toLowerCase()) &&
          item.artist?.name?.toLowerCase().includes(cleanArtist.toLowerCase())
      ) || items[0];

      const dzCover = exact?.album?.cover_medium || exact?.album?.cover;
      if (dzCover) return dzCover;
    }
  } catch {}

  // 2. Запасной вариант — iTunes Search API (хорошо ловит инди и EDM)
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

export default async function handler(req, res) {
  try {
    // 1. Проверяем активный трек
    const nowRes = await fetch(
      `https://api.listenbrainz.org/1/user/${LB_USER}/playing-now`,
      { headers: HEADERS }
    );

    if (nowRes.status === 404) {
      return res.status(404).json({ error: `User "${LB_USER}" not found on ListenBrainz` });
    }

    const nowData = nowRes.ok ? await nowRes.json() : null;
    let listen = nowData?.payload?.listens?.[0];
    let nowplaying = Boolean(listen);

    // 2. Если ничего не играет — берём последний трек
    if (!listen) {
      const recentRes = await fetch(
        `https://api.listenbrainz.org/1/user/${LB_USER}/listens?count=1`,
        { headers: HEADERS }
      );
      if (!recentRes.ok) {
        return res.status(recentRes.status).json({ error: `ListenBrainz error: ${recentRes.status}` });
      }
      const recentData = await recentRes.json();
      listen = recentData?.payload?.listens?.[0];
      nowplaying = false;
    }

    if (!listen?.track_metadata) {
      return res.status(200).json({
        name: null,
        artist: null,
        album: null,
        image: 'img/music.webp',
        nowplaying: false
      });
    }

    const meta = listen.track_metadata;
    const artistName = meta.artist_name || null;
    const trackName = meta.track_name || null;
    const caaMbid = meta.mbid_mapping?.caa_release_mbid || meta.mbid_mapping?.release_mbid;

    let image = caaMbid
      ? `https://coverartarchive.org/release/${caaMbid}/front-250`
      : await findCoverUrl(artistName, trackName);

    if (!image) {
      image = 'img/music.webp';
    }

    res.setHeader('Cache-Control', 'public, s-maxage=15, stale-while-revalidate=30');
    return res.status(200).json({
      name: trackName,
      artist: artistName,
      album: meta.release_name || '',
      image,
      nowplaying
    });
  } catch (err) {
    console.error('ListenBrainz get-music error:', err);
    return res.status(500).json({ error: err.message || 'Failed to load track' });
  }
}
