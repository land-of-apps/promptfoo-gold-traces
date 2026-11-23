import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../../src/server/server';

/**
 * The media route serves files from local storage by a key built from two URL
 * segments. The key must be refused before it reaches storage when it is not of
 * the expected shape, and an unknown but well-formed key must be a plain 404.
 */
describe('media routes', () => {
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    app = createApp();
  });

  describe('GET /api/media/:type/:filename', () => {
    it('refuses a media key that is not an allowed type and hash-named file', async () => {
      const res = await request(app).get('/api/media/config/promptfoo.yaml');
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'Invalid media key' });
    });

    it('returns 404 for a well-formed key that does not exist', async () => {
      const res = await request(app).get('/api/media/image/0123456789ab.png');
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: 'Media not found' });
    });
  });
});
