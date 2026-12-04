import { describe, expect, it } from 'vitest';
import { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from 'axios';
import { classificarErroVinculo, statusEndereco, vinculoEmCurso } from './walletLink';

const A = '0x00000000000000000000000000000000000A1B2C';
const B = '0x00000000000000000000000000000000000d3e4f';
const http = (status: number, data: unknown = {}) => {
  const config = { headers: new AxiosHeaders() } as InternalAxiosRequestConfig;
  return new AxiosError('Request failed', 'ERR_BAD_REQUEST', config, undefined, { status, statusText: '', headers: {}, config, data });
};

describe('statusEndereco', () => {
  it('relates the connected wallet to the stored address, ignoring case', () => {
    expect(statusEndereco(A, null)).toBe('semCarteira');
    expect(statusEndereco(null, A)).toBe('semEndereco');
    expect(statusEndereco(A.toLowerCase(), A)).toBe('vinculado');
    expect(statusEndereco(B, A)).toBe('diferente');
  });
});

describe('classificarErroVinculo', () => {
  it('recognises a signature declined in the wallet, also when wrapped', () => {
    expect(classificarErroVinculo({ code: 4001 })).toBe('cancelado');
    expect(classificarErroVinculo({ name: 'SignMessageError', cause: { name: 'UserRejectedRequestError' } })).toBe('cancelado');
  });
  it('maps the backend answers to explicit reasons', () => {
    expect(classificarErroVinculo(http(409))).toBe('emUso');
    expect(classificarErroVinculo(http(403))).toBe('bloqueado');
    expect(classificarErroVinculo(http(429))).toBe('limite');
    expect(classificarErroVinculo(http(410))).toBe('expirado');
    expect(classificarErroVinculo(http(400, { code: 'NONCE_EXPIRED' }))).toBe('expirado');
    expect(classificarErroVinculo(http(400, { error: 'Challenge expired' }))).toBe('expirado');
  });
  it('treats anything else, including a network failure, as a plain failure', () => {
    expect(classificarErroVinculo(http(500))).toBe('falha');
    expect(classificarErroVinculo(http(400, { error: 'Invalid signature' }))).toBe('falha');
    expect(classificarErroVinculo(new Error('boom'))).toBe('falha');
  });
  it('knows which states are in progress', () => {
    expect(vinculoEmCurso({ tipo: 'assinando' })).toBe(true);
    expect(vinculoEmCurso({ tipo: 'erro', codigo: 'falha' })).toBe(false);
  });
});
