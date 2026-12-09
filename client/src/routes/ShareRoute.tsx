import AppearanceServerSync from '~/components/MindStone/appearance/AppearanceServerSync';
import { AuthContextProvider } from '~/hooks/AuthContext';
import ShareView from '~/components/Share/ShareView';

export default function ShareRoute() {
  return (
    <AuthContextProvider authConfig={{ loginRedirect: '/login', optional: true }}>
      <ShareView />
      {/* The shared-chat page has the Theme and Mode choices too (console #154): a signed-in person's
          change there is saved to their account, as anywhere else. */}
      <AppearanceServerSync />
    </AuthContextProvider>
  );
}
