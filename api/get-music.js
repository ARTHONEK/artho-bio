const LB_USER = encodeURIComponent(process.env.LB_USERNAME || 'arthonek');
const HEADERS = {
  'User-Agent': 'artho-bio/1.0 (https://arthu.ru)'
};

async function resolveCover(mbidMapping) {
  const mbid = mbidMapping?.caa_release_mbid || mbidMapping?.release_mbid;
  if (!mbid) return 'img/music.webp';

  const url = `https://coverartarchive.org/release/${mbid}/front-250`;
  try {
    const head = await fetch(url, { method: 'HEAD', headers: HEADERS });
    return head.ok ? url : 'img/music.webp';
  } catch {
    return 'img/music.webp';
  }
}

export default async function handler(req, res) {
  try {
    // 1. Проверяем, играет ли трек прямо сейчас
    const nowRes = await fetch(
      `https://api.listenbrainz.org/1/user/${LB_USER}/playing-now`,
      { headers: HEADERS }
    );
    const nowData = nowRes.ok ? await nowRes.json() : null;
    let listen = nowData?.payload?.listens?.[0];
    let nowplaying = Boolean(listen);

    // 2. Если сейчас ничего не играет — берём последний трек из истории
    if (!listen) {
      const recentRes = await fetch(
        `https://api.listenbrainz.org/1/user/${LB_USER}/listens?count=1`,
        { headers: HEADERS }
      );
      if (!recentRes.ok) throw new Error('ListenBrainz recent listens error');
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
    const image = await resolveCover(meta.mbid_mapping);

    res.setHeader('Cache-Control', 'public, s-maxage=15, stale-while-revalidate=30');
    return res.status(200).json({
      name: meta.track_name || null,
      artist: meta.artist_name || null,
      album: meta.release_name || '',
      image,
      nowplaying
    });
  } catch (err) {
    console.error('ListenBrainz get-music error:', err);
    return res.status(500).json({ error: 'Failed to load track' });
  }
}
