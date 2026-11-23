import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../../src/server/server';
import { fetchWithProxy } from '../../../src/util/fetch';

// The cloud API is a remote service. The login route's call to it is replaced here.
vi.mock('../../../src/util/fetch', () => ({
  fetchWithProxy: vi.fn(),
}));

/**
 * Signing in to Promptfoo Cloud from the local web UI hands an API key to the
 * cloud service for validation. A request without a key must be refused before
 * any call is made, and a key the service rejects must not be stored.
 */
describe('user routes', () => {
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    app = createApp();
    vi.mocked(fetchWithProxy).mockReset();
  });

  describe('POST /api/user/login', () => {
    it('refuses a login request without an API key', async () => {
      const res = await request(app).post('/api/user/login').send({});
      expect(res.status).toBe(400);
      expect(res.body.error).toContain('apiKey');
      expect(fetchWithProxy).not.toHaveBeenCalled();
    });

    it('refuses an API key the cloud service rejects', async () => {
      vi.mocked(fetchWithProxy).mockResolvedValue({
        ok: false,
        status: 401,
        statusText: 'Unauthorized',
        text: async () => 'invalid token',
      } as unknown as Response);

      const res = await request(app)
        .post('/api/user/login')
        .send({ apiKey: 'not-a-real-key', apiHost: 'https://cloud.example.invalid' });

      expect(res.status).toBe(401);
      expect(res.body).toEqual({ error: 'Invalid API key or authentication failed' });
      expect(fetchWithProxy).toHaveBeenCalledTimes(1);
    });
  });
});
