'use strict';
const { DEFAULT_SERVER_URL } = require('./store');

/** Client for the AntiDetect Browser sync server API contract. */
class SyncClient {
  constructor({ serverUrl = DEFAULT_SERVER_URL, token = '', fetchImpl = globalThis.fetch } = {}) {
    this.serverUrl = String(serverUrl || DEFAULT_SERVER_URL).replace(/\/+$/, '');
    this.token = token || '';
    this.fetch = fetchImpl;
  }
  async request(method, pathName, body) {
    if (!this.serverUrl) throw new Error('No sync server configured (local mode) - set a server URL in Settings to enable sync');
    let res;
    try {
      res = await this.fetch(this.serverUrl + pathName, {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (e) {
      throw new Error(`Cannot reach sync server ${this.serverUrl}: ${e.message}`);
    }
    let data = null;
    const text = await res.text().catch(() => '');
    if (text) { try { data = JSON.parse(text); } catch { data = { raw: text }; } }
    if (!res.ok) {
      const err = new Error((data && (data.error || data.message)) || `Server error HTTP ${res.status}`);
      err.status = res.status;
      err.data = data;
      if (res.status === 409 && data) { err.lockedBy = data.lockedBy; err.since = data.since; }
      throw err;
    }
    return data;
  }
  async login(username, password) {
    const data = await this.request('POST', '/api/auth/login', { username, password });
    this.token = data.token;
    return data; // {token, user:{id,username,role}}
  }
  me() { return this.request('GET', '/api/me'); }
  listProfiles() { return this.request('GET', '/api/profiles'); }
  createProfile(profile) { return this.request('POST', '/api/profiles', { profile }); }
  updateProfile(id, profile) { return this.request('PUT', `/api/profiles/${encodeURIComponent(id)}`, { profile }); }
  /** Upsert: PUT, fall back to POST when the server does not know the id yet. */
  async pushProfile(profile) {
    try { return await this.updateProfile(profile.id, profile); }
    catch (e) {
      if (e.status === 404) return this.createProfile(profile);
      throw e;
    }
  }
  deleteProfile(id) { return this.request('DELETE', `/api/profiles/${encodeURIComponent(id)}`); }
  putBlob(id, base64) { return this.request('PUT', `/api/profiles/${encodeURIComponent(id)}/blob`, { data: base64 }); }
  getBlob(id) { return this.request('GET', `/api/profiles/${encodeURIComponent(id)}/blob`); }
  lock(id) { return this.request('POST', `/api/profiles/${encodeURIComponent(id)}/lock`); }
  unlock(id) { return this.request('POST', `/api/profiles/${encodeURIComponent(id)}/unlock`); }
  heartbeat(id) { return this.request('POST', `/api/profiles/${encodeURIComponent(id)}/heartbeat`); }
  async register(username, email, password) {
    // Creates a pending registration and emails a verification code —
    // the account is created only after verifyCode succeeds.
    return this.request('POST', '/api/auth/register', { username, email, password });
  }
  async requestCode(email) {
    return this.request('POST', '/api/auth/request-code', { email });
  }
  async verifyCode(email, code) {
    const data = await this.request('POST', '/api/auth/verify', { email, code });
    if (data && data.token) this.token = data.token;
    return data;
  }
  // team members + permissions
  listMembers() { return this.request('GET', '/api/team/members'); }
  addMember(member) { return this.request('POST', '/api/team/members', member); }
  updateMember(id, patch) { return this.request('PATCH', `/api/team/members/${encodeURIComponent(id)}`, patch); }
  removeMember(id) { return this.request('DELETE', `/api/team/members/${encodeURIComponent(id)}`); }
  logs(limit = 100) { return this.request('GET', `/api/logs?limit=${limit}`); }
  // transfer
  createTransfer(profileId, includeProxy = false) {
    return this.request('POST', '/api/transfer', { profileId, includeProxy: includeProxy === true });
  }
  redeemTransfer(code) { return this.request('POST', '/api/transfer/redeem', { code }); }
  listTransfers() { return this.request('GET', '/api/transfer'); }
  cancelTransfer(id) { return this.request('DELETE', `/api/transfer/${encodeURIComponent(id)}`); }
  // proxy library + extensions metadata
  listProxies() { return this.request('GET', '/api/proxies'); }
  createProxy(proxy) { return this.request('POST', '/api/proxies', proxy); }
  updateProxy(id, proxy) { return this.request('PATCH', `/api/proxies/${encodeURIComponent(id)}`, proxy); }
  deleteProxy(id) { return this.request('DELETE', `/api/proxies/${encodeURIComponent(id)}`); }
  listExtensions() { return this.request('GET', '/api/extensions'); }
  createExtension(ext) { return this.request('POST', '/api/extensions', ext); }
  updateExtension(id, ext) { return this.request('PATCH', `/api/extensions/${encodeURIComponent(id)}`, ext); }
  deleteExtension(id) { return this.request('DELETE', `/api/extensions/${encodeURIComponent(id)}`); }
  // recycle bin
  listDeletedProfiles() { return this.request('GET', '/api/profiles?deleted=1'); }
  restoreProfile(id) { return this.request('POST', `/api/profiles/${encodeURIComponent(id)}/restore`); }
  permanentDeleteProfile(id) { return this.request('DELETE', `/api/profiles/${encodeURIComponent(id)}?permanent=1`); }
  // legacy admin users (v1 server)
  listUsers() { return this.request('GET', '/api/users'); }
  createUser(user) { return this.request('POST', '/api/users', user); }
  deleteUser(id) { return this.request('DELETE', `/api/users/${encodeURIComponent(id)}`); }
}
module.exports = { SyncClient };
