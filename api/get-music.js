const LB_USER = encodeURIComponent(process.env.LB_USERNAME || 'artho');
const HEADERS = {
  'User-Agent': 'artho-bio/1.0 (https://arthu.ru)'
};

async function findDeezerCover(artist, track) {
  if (!artist || !track) return null;
  try {
    const q = encodeURIComponent(`artist:"${artist}" track:"${track}"`);
    const res = await fetch(`https://api.deezer.com/search?q=${q}&limit=1`);
    if (!res.ok) return null;
    const data = await res.json();
    return data?.data?.[0]?.album?.cover_medium || data?.data?.[0]?.album?.cover || null;
  } catch {
    return null;
  }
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

    // 2. Если сейчас ничего не играет — берём последний трек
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
      : await findDeezerCover(artistName, trackName);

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
