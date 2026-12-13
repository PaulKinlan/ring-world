// Fail-closed owner verification for SidekickDO and its HTTP gateway using server-issued #4859 identity.
import { resolveServerIdentity } from '../day-atlas/identity.ts';
import type { Env } from '../env.ts';
import { verifyAgentToken } from '../identity/agent.ts';
import { type SidekickOwnerAuthResult, validateSidekickOwnerId } from './types.ts';

/**
 * Authenticates the caller strictly against server-issued credentials:
 * - `Authorization: Bearer agent:p_<32hex>:1.<exp>.<sig>` (`verifyAgentToken`), OR
 * - Existing HMAC-signed `Cookie: arcward_id=p_<32hex>.<hmac>` (`resolveServerIdentity` with no new mint).
 */
export async function verifySidekickOwnerRequest(
  request: Request,
  env: Partial<Env>,
): Promise<SidekickOwnerAuthResult> {
  const safeEnv = env as Env;
  const authHeader = request.headers.get('Authorization');
  if (authHeader !== null) {
    const agentId = await verifyAgentToken(request, safeEnv);
    if (!agentId) {
      return {
        ok: false,
        status: 401,
        code: 'invalid_owner_token',
        error: 'invalid or expired owner bearer token',
      };
    }
    const rawOwner = agentId.startsWith('agent:')
      ? agentId.slice('agent:'.length, agentId.lastIndexOf(':'))
      : '';
    const ownerId = validateSidekickOwnerId(rawOwner);
    if (!ownerId) {
      return {
        ok: false,
        status: 403,
        code: 'forbidden_owner',
        error: 'token owner id invalid',
      };
    }
    return { ok: true, ownerId, authKind: 'token', existingSession: true };
  }

  if (!request.headers.get('Cookie')) {
    return {
      ok: false,
      status: 401,
      code: 'owner_token_required',
      error: 'signed owner cookie or bearer token required',
    };
  }
  const identity = await resolveServerIdentity(request, safeEnv);
  if (!identity.ok) {
    return {
      ok: false,
      status: identity.status,
      code: identity.code,
      error: identity.error,
    };
  }
  if (identity.setCookie) {
    return {
      ok: false,
      status: 401,
      code: 'owner_token_required',
      error: 'existing signed owner session cookie required',
    };
  }
  const ownerId = validateSidekickOwnerId(identity.playerId);
  if (!ownerId) {
    return {
      ok: false,
      status: 403,
      code: 'forbidden_owner',
      error: 'session owner id invalid',
    };
  }
  return { ok: true, ownerId, authKind: 'cookie', existingSession: true };
}
