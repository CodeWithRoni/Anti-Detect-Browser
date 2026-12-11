'use strict';
/** Team permission model (mirrors server contract). Pure logic, unit-tested. */
const PERMISSIONS = [
  'profile.open', 'profile.create', 'profile.edit', 'profile.delete', 'profile.clone',
  'profile.bulk', 'proxy.view', 'proxy.edit', 'cookie.import', 'cookie.export',
  'fingerprint.edit', 'profile.transfer', 'extension.manage', 'team.manage', 'api.use',
];
/**
 * can(team, permission)
 * - Not logged in (team == null): local mode, everything allowed.
 * - Leader (role 'leader'/'admin'/'owner'): everything allowed.
 * - Member: only granted permissions.
 */
function can(team, permission) {
  if (!team) return true;
  const role = team.role || (team.isLeader ? 'leader' : 'member');
  if (role === 'leader' || role === 'admin' || role === 'owner') return true;
  return Array.isArray(team.permissions) && team.permissions.includes(permission);
}
/** Map UI action -> required permission (null = always allowed). */
const ACTION_PERMISSIONS = {
  open: 'profile.open', stop: 'profile.open', create: 'profile.create', edit: 'profile.edit',
  delete: 'profile.delete', clone: 'profile.clone', bulkCreate: 'profile.bulk',
  bulkImport: 'profile.bulk', bulkEdit: 'profile.bulk', recycleRestore: 'profile.delete',
  recyclePurge: 'profile.delete', transfer: 'profile.transfer',
  cookieImport: 'cookie.import', cookieExport: 'cookie.export', cookieEdit: 'cookie.import',
  fingerprint: 'fingerprint.edit', proxyView: 'proxy.view', proxyEdit: 'proxy.edit',
  extensions: 'extension.manage', teamManage: 'team.manage', localApi: 'api.use',
};
function canDo(team, action) {
  const perm = ACTION_PERMISSIONS[action];
  return perm ? can(team, perm) : true;
}
module.exports = { PERMISSIONS, ACTION_PERMISSIONS, can, canDo };
