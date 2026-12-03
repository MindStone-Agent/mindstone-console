import { Permissions, PermissionBits, PermissionTypes } from 'librechat-data-provider';
import { useHasAccess } from '~/hooks/Roles';

/**
 * The permission level the agent builder's agent list asks for. It still keys on the
 * MARKETPLACE "use" permission (admins by default), which no client screen sets any more
 * (there is no marketplace UI); `interface.marketplace` in librechat.yaml controls it.
 */
const useAgentDefaultPermissionLevel = () => {
  const hasMarketplaceAccess = useHasAccess({
    permissionType: PermissionTypes.MARKETPLACE,
    permission: Permissions.USE,
  });

  // With the permission: agents the person can edit. Without it: agents they can view.
  return hasMarketplaceAccess ? PermissionBits.EDIT : PermissionBits.VIEW;
};

export default useAgentDefaultPermissionLevel;
