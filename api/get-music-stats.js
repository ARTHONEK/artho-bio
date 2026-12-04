const LB_USER = encodeURIComponent(process.env.LB_USERNAME || 'arthonek');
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

const IGNORED_TAGS = new Set([
  'seen live', 'favorites', 'favourite', 'female vocalists',
  'male vocalists', 'awesome', 'my favorites', 'russian',
  'under 2000 listeners', 'all', 'favorite artists'
]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchTopGenresFromMB(mbids) {
  const genreCounts = {};
  // MusicBrainz ограничивает частоту запросов, поэтому берём до 5 артистов последовательно
  for (const mbid of mbids.slice(0, 5)) {
    if (!mbid) continue;
    try {
      const res = await fetch(
        `https://musicbrainz.org/ws/2/artist/${mbid}?inc=tags&fmt=json`,
        { headers: HEADERS }
      );
      if (res.ok) {
        const data = await res.json();
        const tags = Array.isArray(data?.tags) ? data.tags : [];
        tags
          .sort((a, b) => (b.count || 0) - (a.count || 0))
          .slice(0, 3)
          .forEach((t) => {
            const clean = String(t.name || '').toLowerCase().trim();
            if (clean && !IGNORED_TAGS.has(clean)) {
              genreCounts[clean] = (genreCounts[clean] || 0) + (Number(t.count) || 1);
            }
          });
      }
    } catch {}
    await sleep(1100); // уважаем rate-limit MusicBrainz (~1 req/sec)
  }

  return Object.entries(genreCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([genre]) => genre);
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

    const rawArtists = artistsPayload?.artists || [];
    const topArtists = rawArtists.map((a) => ({
      name: a.artist_name,
      playcount: a.listen_count || 0
    }));

    const rawRecordings = recordingsPayload?.recordings || [];
    const topTracks = rawRecordings.map((t) => {
      const caaMbid = t.caa_release_mbid || t.release_mbid;
      return {
        name: t.track_name,
        artist: t.artist_name,
        playcount: t.listen_count || 0,
        image: caaMbid ? `https://coverartarchive.org/release/${caaMbid}/front-250` : 'img/music.webp'
      };
    });

    const artistMbids = rawArtists.map((a) => a.artist_mbid).filter(Boolean);
    const topGenres = artistMbids.length ? await fetchTopGenresFromMB(artistMbids) : [];
    const totalScrobbles = countPayload?.count || 0;

    res.setHeader('Cache-Control', 'public, s-maxage=900, stale-while-revalidate=1800');
    return res.status(200).json({
      topArtists,
      topTracks,
      topGenres,
      totalScrobbles
    });
  } catch (err) {
    console.error('ListenBrainz get-music-stats error:', err);
    return res.status(500).json({ error: 'Failed to load music stats' });
  }
}
