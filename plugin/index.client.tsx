import type { PluginClientContext } from '@getpaseo/plugin/client';
import { DevinModelPickerItem } from './client/model-picker.tsx';
import { DabScreen, DabSidebarItem } from './client/dab-ui.tsx';

export default function contribute(client: PluginClientContext) {
  client.addScreen({ id: 'dab', title: 'Devin ACP Bridge', Component: DabScreen });
  client.addSettingsScreen({ id: 'dab-settings', title: '状態と更新', icon: 'RefreshCw', Component: DabScreen });   // Settings > Plugins > Devin (DAB)
  client.addComposerItem({ id: 'devin-model-picker', Component: DevinModelPickerItem });
  client.addSidebarFooterItem({ id: 'dab-update', title: 'DAB', Component: DabSidebarItem });
  client.addCommandCenterItem({ id: 'dab-open', title: 'DAB の状態と更新', icon: 'RefreshCw', context: 'global', onSelect({ openScreen }) { openScreen({ screenId: 'dab' }); } });
  return () => {};
}
