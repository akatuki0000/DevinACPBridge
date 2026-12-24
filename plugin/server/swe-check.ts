// SWE-check is not in Devin's model list, and Devin starts another model without an error when it does not know the requested one.
import type { AcpTransformer } from '@getpaseo/plugin/server/acp';
import type { ProviderInput, ProviderModel } from '@getpaseo/plugin/server/provider';

export const SWE_CHECK = 'swe-check';
const MODEL: ProviderModel = { id: SWE_CHECK, label: 'SWE-check', description: 'Devin のコードレビュー専用モデル', isDefault: true };
const wrongModel = (actual: unknown) => new Error(`SWE-check を使えません。Devin CLI は別のモデル(${typeof actual === 'string' ? actual : '不明'})で起動しました。SWE-check の提供状況か、アカウントの利用権限が変わった可能性があります`);

export const sweCheckTransformer: AcpTransformer = {
  async discover(catalog, { config }) {
    const actual = (await config.read())['model']; if (actual !== SWE_CHECK) throw wrongModel(actual);
    return { ...catalog, models: [MODEL], defaultModel: SWE_CHECK, thinkingOptions: [], defaultThinkingOption: undefined };
  },
  // Never sets the model: Devin accepts the name, which would hide that it runs another one.
  async configure(change, { config }) {
    if (change.target !== 'model') return 'pass';
    if (change.value !== null && change.value !== SWE_CHECK) throw new Error('このプロバイダで使えるモデルは SWE-check だけです');
    const actual = (await config.read())['model']; if (actual !== SWE_CHECK) throw wrongModel(actual);
    return 'handled';
  },
  config: (state) => ({ ...state, models: [MODEL] }),
};
/** Paseo may leave the model out; naming it makes the check above run for every conversation. */
export const withSweCheck = (input: ProviderInput): ProviderInput => (input.type === 'session.open' && !input.config.model ? { ...input, config: { ...input.config, model: SWE_CHECK } } : input);
