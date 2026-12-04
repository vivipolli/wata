import { describe, expect, it, beforeEach } from 'vitest';
import type { AxiosAdapter } from 'axios';
import apiClient from './api';
import { useUltimoErro } from './requestIds';

// The API client records the request id of every failed response, so error states can show it
describe('apiClient error interceptor', () => {
  beforeEach(() => useUltimoErro.setState({ requestId: null, em: 0 }));

  it('records the request id a failed response carries', async () => {
    const adapter: AxiosAdapter = async (config) => Promise.reject(Object.assign(new Error('Request failed'), {
      config, response: { status: 502, statusText: 'Bad Gateway', headers: {}, config, data: { success: false, error: 'x', requestId: 'f36dac36-bfc4-469d-b81a-a6cf46f72792' } }
    }));
    await expect(apiClient.get('/agreements', { adapter })).rejects.toMatchObject({ response: { status: 502 } });
    expect(useUltimoErro.getState().requestId).toBe('f36dac36-bfc4-469d-b81a-a6cf46f72792');
  });
});
