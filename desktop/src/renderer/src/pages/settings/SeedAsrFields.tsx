import { SEED_RESOURCE_CONCURRENT, SEED_RESOURCE_DURATION } from "../../lib/recognitionConfig";
import type { ModelConfig } from "./prototypeTypes";

export function SeedAsrFields({ id, value, onChange }: { id: string; value: ModelConfig; onChange: (field: keyof ModelConfig, value: string) => void }) {
  const legacy = value.seedAsrAuthMode === "legacy";
  return <>
    <p className="qs-model-description">请在火山引擎开通「豆包语音识别 2.0」。这是官方 API 通道，与豆包网页登录通道分别配置。使用固定官方 WebSocket 地址，无需填写地址或模型名；凭证只在本机填写，填好保存后可点击测试。测试会联网发送合成探针音频，可能产生服务费用。</p>
    <div className="qs-model-field">
      <label className="qs-settings-label" htmlFor={id + "-auth"}>鉴权方式</label>
      <select id={id + "-auth"} className="qs-settings-input" value={value.seedAsrAuthMode ?? "api-key"} onChange={e => onChange("seedAsrAuthMode", e.target.value)}>
        <option value="api-key">新密钥模式（API Key）</option>
        <option value="legacy">旧版凭证（APP ID + Access Token）</option>
      </select>
    </div>
    {legacy ? <>
      <div className="qs-model-field">
        <label className="qs-settings-label" htmlFor={id + "-app-id"}>APP ID</label>
        <input id={id + "-app-id"} className="qs-settings-input" value={value.seedAsrAppId ?? ""} onChange={e => onChange("seedAsrAppId", e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} required />
      </div>
      <div className="qs-model-field">
        <label className="qs-settings-label" htmlFor={id + "-token"}>Access Token</label>
        <input id={id + "-token"} className="qs-settings-input" type="password" value={value.seedAsrAccessToken ?? ""} onChange={e => onChange("seedAsrAccessToken", e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} required />
      </div>
    </> : <div className="qs-model-field">
      <label className="qs-settings-label" htmlFor={id + "-seed-key"}>API Key</label>
      <input id={id + "-seed-key"} className="qs-settings-input" type="password" value={value.seedAsrApiKey ?? ""} onChange={e => onChange("seedAsrApiKey", e.target.value)} autoComplete="off" autoCapitalize="none" spellCheck={false} required />
    </div>}
    <div className="qs-model-field">
      <label className="qs-settings-label" htmlFor={id + "-resource"}>资源规格</label>
      <select id={id + "-resource"} className="qs-settings-input" value={value.seedAsrResourceId || SEED_RESOURCE_DURATION} onChange={e => onChange("seedAsrResourceId", e.target.value)}>
        <option value={SEED_RESOURCE_DURATION}>{SEED_RESOURCE_DURATION}（时长）</option>
        <option value={SEED_RESOURCE_CONCURRENT}>{SEED_RESOURCE_CONCURRENT}（并发）</option>
      </select>
      <p className="qs-model-description">选择已开通的资源规格，识别与连接测试可能产生服务费用。</p>
    </div>
  </>;
}
