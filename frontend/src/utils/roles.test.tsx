import { describe, expect, it } from 'vitest';
import { SELF_REGISTER_ROLES, USER_ROLES } from './constants';

describe('roles', () => {
  it('matches the backend role names exactly', () => {
    expect(USER_ROLES).toEqual({ PRODUCER: 'PRODUCER', INVESTOR: 'INVESTOR', MANAGER: 'MANAGER' });
  });

  it('never offers the manager role for self-registration', () => {
    expect(SELF_REGISTER_ROLES).not.toContain('MANAGER');
  });
});
