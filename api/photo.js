const BOT_TOKEN = process.env.TELEGRAM_TOKEN;

const MIME_BY_EXT = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
};

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  const fileId = typeof req.query?.id === 'string' ? req.query.id.trim() : '';

  // Базовая валидация file_id, чтобы не слать мусор в Telegram API
  if (!fileId || !/^[A-Za-z0-9_-]{10,200}$/.test(fileId)) {
    return res.status(400).json({ error: 'Invalid file id' });
  }

  if (!BOT_TOKEN) {
    return res.status(500).json({ error: 'BOT_TOKEN is not configured' });
  }

  try {
    const metaRes = await fetch(
      `https://api.telegram.org/bot${BOT_TOKEN}/getFile?file_id=${encodeURIComponent(fileId)}`
    );

    if (!metaRes.ok) {
      return res.status(502).json({ error: 'Failed to query Telegram getFile' });
    }

    const meta = await metaRes.json();
    const filePath = meta?.result?.file_path;

    if (!meta?.ok || !filePath) {
      return res.status(404).json({ error: 'File not found on Telegram servers' });
    }

    const fileRes = await fetch(
      `https://api.telegram.org/file/bot${BOT_TOKEN}/${filePath}`
    );

    if (!fileRes.ok) {
      return res.status(502).json({ error: 'Failed to download file from Telegram' });
    }

    const ext = filePath.split('.').pop()?.toLowerCase() || '';
    const contentType =
      MIME_BY_EXT[ext] || fileRes.headers.get('content-type') || 'application/octet-stream';

    const arrayBuffer = await arrayBufferFromResponse(fileRes);
    const buffer = Buffer.from(arrayBuffer);

    // Кэшируем на сутки на CDN и в браузере
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=86400, stale-while-revalidate=604800');
    return res.status(200).send(buffer);
  } catch (error) {
    console.error('Photo proxy error:', error);
    return res.status(500).json({ error: 'Internal proxy error' });
  }
}

async function arrayBufferFromResponse(response) {
  return await response.arrayBuffer();
}
