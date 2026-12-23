import type { PluginClientContext } from '@getpaseo/plugin/client';
import { DabScreen, DabSidebarItem } from './client/dab-ui.tsx';

export default function contribute(client: PluginClientContext) {
  client.addScreen({ id: 'dab', title: 'Devin ACP Bridge', Component: DabScreen });
  client.addSettingsScreen({ id: 'dab-settings', title: '状態と更新', icon: 'RefreshCw', Component: DabScreen });   // Settings > Plugins > Devin (DAB)
  client.addSidebarFooterItem({ id: 'dab-update', title: 'DAB: 要更新', Component: DabSidebarItem });
  client.addCommandCenterItem({ id: 'dab-open', title: 'DAB の状態と更新', icon: 'RefreshCw', context: 'global', onSelect({ openScreen }) { openScreen({ screenId: 'dab' }); } });
  return () => {};
}
