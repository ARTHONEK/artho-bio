const LB_USER = encodeURIComponent(process.env.LB_USERNAME || 'artho');
const HEADERS = {
  'User-Agent': 'artho-bio/1.0 (https://arthu.ru)'
};

const PERIOD_MAP = {
  '7day': 'week',
  '1month': 'month',
  '3month': 'quarter',
  '6month': 'half_yearly',
  '12month': 'year',
  'overall': 'all_time'
};

const PERIOD_SECONDS = {
  '7day': 7 * 86400,
  '1month': 30 * 86400,
  '3month': 90 * 86400,
  '6month': 180 * 86400,
  '12month': 365 * 86400,
  'overall': Infinity
};

// Сколько последних скробблов тянуть в фолбэке под каждый период
const FALLBACK_FETCH_LIMIT = {
  '7day': 300,
  '1month': 900,
  '3month': 1500,
  '6month': 2250,
  '12month': 3000,
  'overall': 10000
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

function aggregateFromListens(listens, periodKey) {
  const nowSec = Math.floor(Date.now() / 1000);
  const maxAge = PERIOD_SECONDS[periodKey] ?? PERIOD_SECONDS['7day'];

  const artistMap = new Map();
  const trackMap = new Map();

  for (const item of listens) {
    if (maxAge !== Infinity && item.listened_at && nowSec - item.listened_at > maxAge) {
      continue;
    }

    const meta = item.track_metadata;
    if (!meta?.artist_name || !meta?.track_name) continue;

    const artist = meta.artist_name.trim();
    const track = meta.track_name.trim();
    const caaMbid = meta.mbid_mapping?.caa_release_mbid || meta.mbid_mapping?.release_mbid || null;

    artistMap.set(artist, (artistMap.get(artist) || 0) + 1);

    const trackKey = `${artist.toLowerCase()}:::${track.toLowerCase()}`;
    const existing = trackMap.get(trackKey);
    if (existing) {
      existing.playcount += 1;
      if (!existing.caaMbid && caaMbid) existing.caaMbid = caaMbid;
    } else {
      trackMap.set(trackKey, {
        name: track,
        artist,
        playcount: 1,
        caaMbid
      });
    }
  }

  const topArtists = Array.from(artistMap.entries())
    .map(([name, playcount]) => ({ name, playcount }))
    .sort((a, b) => b.playcount - a.playcount)
    .slice(0, 5);

  const rawTopTracks = Array.from(trackMap.values())
    .sort((a, b) => b.playcount - a.playcount)
    .slice(0, 5);

  return { topArtists, rawTopTracks };
}

export default async function handler(req, res) {
  const rawPeriod = PERIOD_MAP[req.query.period] ? req.query.period : '7day';
  const lbRange = PERIOD_MAP[rawPeriod];

  try {
    const [artistsRes, recordingsRes, countRes] = await Promise.allSettled([
      fetch(
        `https://api.listenbrainz.org/1/stats/user/${LB_USER}/artists?range=${lbRange}&count=5`,
        { headers: HEADERS }
      ).then((r) => (r.status === 200 ? r.json() : null)),

      fetch(
        `https://api.listenbrainz.org/1/stats/user/${LB_USER}/recordings?range=${lbRange}&count=5`,
        { headers: HEADERS }
      ).then((r) => (r.status === 200 ? r.json() : null)),

      fetch(
        `https://api.listenbrainz.org/1/user/${LB_USER}/listen-count`,
        { headers: HEADERS }
      ).then((r) => (r.ok ? r.json() : null))
    ]);

    const artistsPayload = artistsRes.status === 'fulfilled' ? artistsRes.value?.payload : null;
    const recordingsPayload = recordingsRes.status === 'fulfilled' ? recordingsRes.value?.payload : null;
    const countPayload = countRes.status === 'fulfilled' ? countRes.value?.payload : null;

    let topArtists = (artistsPayload?.artists || []).map((a) => ({
      name: a.artist_name,
      playcount: a.listen_count || 0
    }));

    let rawTopTracks = (recordingsPayload?.recordings || []).map((t) => ({
      name: t.track_name,
      artist: t.artist_name,
      playcount: t.listen_count || 0,
      caaMbid: t.caa_release_mbid || t.release_mbid || null
    }));

    if (!topArtists.length || !rawTopTracks.length) {
      const fetchLimit = FALLBACK_FETCH_LIMIT[rawPeriod] || 100;
      const listensRes = await fetch(
        `https://api.listenbrainz.org/1/user/${LB_USER}/listens?count=${fetchLimit}`,
        { headers: HEADERS }
      );
      if (listensRes.ok) {
        const listensData = await listensRes.json();
        const fallback = aggregateFromListens(listensData?.payload?.listens || [], rawPeriod);
        if (!topArtists.length) topArtists = fallback.topArtists;
        if (!rawTopTracks.length) rawTopTracks = fallback.rawTopTracks;
      }
    }

    const topTracks = await Promise.all(
      rawTopTracks.map(async (t) => {
        let image = t.caaMbid
          ? `https://coverartarchive.org/release/${t.caaMbid}/front-250`
          : await findCoverUrl(t.artist, t.name);

        if (!image) {
          image = 'img/music.webp';
        }

        return {
          name: t.name,
          artist: t.artist,
          playcount: t.playcount,
          image
        };
      })
    );

    const totalScrobbles = countPayload?.count || 0;

    res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=600');
    return res.status(200).json({
      topArtists,
      topTracks,
      topGenres: [],
      totalScrobbles
    });
  } catch (err) {
    console.error('ListenBrainz get-music-stats error:', err);
    return res.status(500).json({ error: 'Failed to load music stats' });
  }
}
