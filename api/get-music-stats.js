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
  const rawPeriod = req.query.period;
  const lbRange = PERIOD_MAP[rawPeriod] || 'week';

  try {
    const [artistsRes, recordingsRes, countRes] = await Promise.allSettled([
      fetch(
        `https://api.listenbrainz.org/1/stats/user/${LB_USER}/artists?range=${lbRange}&count=5`,
        { headers: HEADERS }
      ).then((r) => (r.ok ? r.json() : null)),

      fetch(
        `https://api.listenbrainz.org/1/stats/user/${LB_USER}/recordings?range=${lbRange}&count=5`,
        { headers: HEADERS }
      ).then((r) => (r.ok ? r.json() : null)),

      fetch(
        `https://api.listenbrainz.org/1/user/${LB_USER}/listen-count`,
        { headers: HEADERS }
      ).then((r) => (r.ok ? r.json() : null))
    ]);

    const artistsPayload = artistsRes.status === 'fulfilled' ? artistsRes.value?.payload : null;
    const recordingsPayload = recordingsRes.status === 'fulfilled' ? recordingsRes.value?.payload : null;
    const countPayload = countRes.status === 'fulfilled' ? countRes.value?.payload : null;

    const topArtists = (artistsPayload?.artists || []).map((a) => ({
      name: a.artist_name,
      playcount: a.listen_count || 0
    }));

    const rawRecordings = recordingsPayload?.recordings || [];
    const topTracks = await Promise.all(
      rawRecordings.map(async (t) => {
        const caaMbid = t.caa_release_mbid || t.release_mbid;
        let image = caaMbid
          ? `https://coverartarchive.org/release/${caaMbid}/front-250`
          : await findDeezerCover(t.artist_name, t.track_name);

        if (!image) {
          image = 'img/music.webp';
        }

        return {
          name: t.track_name,
          artist: t.artist_name,
          playcount: t.listen_count || 0,
          image
        };
      })
    );

    const totalScrobbles = countPayload?.count || 0;

    res.setHeader('Cache-Control', 'public, s-maxage=900, stale-while-revalidate=1800');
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
