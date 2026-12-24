import { useRpc, type PluginSidebarItemProps, type PluginSurfaceProps } from '@getpaseo/plugin/client';
import { SidebarRow } from '@getpaseo/plugin/client/ui';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { setChannelRpc, statusRpc, updateRpc, type DabStatus } from '../shared/dab.ts';

const LABEL = { ok: '正常', expiring: '期限が近い', update_required: '更新が必要', not_configured: '未設定', broken: '確認できない' } as const;
function useDabStatus() {
  const fetchStatus = useRpc(statusRpc);
  return useQuery({ queryKey: ['devin-dab', 'status'], queryFn: () => fetchStatus({}), refetchInterval: (q) => ((q.state.data as DabStatus | undefined)?.running ? 2000 : 60000) });
}
/** Stays in the sidebar for as long as something needs attention; renders nothing otherwise. */
export function DabSidebarItem({ openScreen, currentScreen }: PluginSidebarItemProps) {
  const { data } = useDabStatus();
  if (!data || data.targets.every((t) => t.state === 'ok')) return null;
  const label = data.running ? 'DAB: 実行中' : data.targets.some((t) => t.state === 'not_configured') ? 'DAB: 未設定' : data.targets.some((t) => t.state === 'update_required' || t.state === 'broken') ? 'DAB: 要更新' : 'DAB: 期限が近い';
  return <SidebarRow icon="TriangleAlert" label={label} active={currentScreen?.screenId === 'dab'} onPress={() => openScreen({ screenId: 'dab' })} />;
}

export function DabScreen({ theme, layout }: PluginSurfaceProps) {
  const query = useDabStatus();
  const startUpdate = useRpc(updateRpc);
  const update = useMutation({ mutationFn: () => startUpdate({}), onSettled: () => { void query.refetch(); } });
  const setChannel = useRpc(setChannelRpc);
  const choose = useMutation({ mutationFn: (channel: DabStatus['cli']['choice']) => setChannel({ channel }), onSettled: () => { void query.refetch(); } });
  const data = query.data;
  const busy = !!data?.running || update.isPending || choose.isPending;
  const setup = !!data?.targets.some((t) => t.state === 'not_configured');
  const text = { color: theme.colors.foreground, fontSize: theme.fontSize?.base ?? 14 };
  const muted = { color: theme.colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12 };
  return (
    <ScrollView style={{ flex: 1, backgroundColor: theme.colors.surface0 }} contentContainerStyle={{ padding: layout.compact ? 16 : 24, gap: 12 }}>
      {query.error ? <Text style={text}>状態を取得できません: {String((query.error as Error).message)}</Text> : null}
      {data?.targets.map((t) => (
        <View key={t.id} style={{ gap: 2 }}>
          <Text style={text}>{t.id}: {LABEL[t.state]}</Text>
          <Text style={muted}>{t.detail}{t.expiresAt ? `（期限 ${new Date(t.expiresAt).toLocaleDateString()}）` : ''}</Text>
        </View>
      ))}
      {data ? (
        <View style={{ gap: 6 }}>
          <Text style={text}>使う Devin CLI</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {([[null, '共通の設定に従う'], ['next', 'NEXT'], ['stable', '無印']] as const).map(([value, label]) => (
              <Pressable key={label} accessibilityRole="radio" accessibilityLabel={label} accessibilityState={{ checked: data.cli.choice === value, disabled: busy }} disabled={busy} onPress={() => choose.mutate(value)}
                style={{ paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: data.cli.choice === value ? theme.colors.accent : theme.colors.border, opacity: busy ? 0.6 : 1 }}>
                <Text style={text}>{label}</Text>
              </Pressable>
            ))}
          </View>
          <Text style={muted}>{data.cli.exe ? `${data.cli.channel === 'next' ? 'NEXT' : '無印'}: ${data.cli.exe}` : `${data.cli.channel === 'next' ? 'NEXT' : '無印'} の Devin CLI がありません。設定 > プラグイン > Devin CLI から取得してください`}</Text>
          <Text style={muted}>NEXT と無印では会話の保存先が別です。変更は、下の更新に合格した後に反映されます。</Text>
          {choose.error ? <Text style={text}>{String((choose.error as Error).message)}</Text> : null}
        </View>
      ) : null}
      {setup ? <Text style={muted}>セットアップは、インストール済みの Devin CLI を探して dab.json を作り、profile の役割指示を各 session の最初の依頼文に入れる方式を有効にします（system-level ではありません）。同じことをする別の plugin がある場合は、二重に入るので実行しないでください。</Text> : null}
      <Text style={muted}>実行すると、devin.exe の署名を確認してから、provider ごとに 3 turn のモデル呼び出しで役割が届くかを試します。合格した場合だけ設定を書き換えます。</Text>
      <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy }} disabled={busy} onPress={() => update.mutate()}
        style={{ alignSelf: 'flex-start', paddingHorizontal: 16, paddingVertical: 10, borderRadius: 8, backgroundColor: theme.colors.surface2, opacity: busy ? 0.6 : 1 }}>
        <Text style={text}>{busy ? '実行中…' : setup ? 'セットアップを実行' : '更新を実行'}</Text>
      </Pressable>
      {data?.log.map((line, i) => <Text key={i} style={muted}>{line}</Text>)}
    </ScrollView>
  );
}
