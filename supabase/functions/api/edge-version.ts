// ============================================================
// Edge 自身版本（第 8 波 S1；R7 P1-1）
//
// DEPLOY_SHA 是 deploy-supabase workflow 寫的 secret，只代表「最後一次 workflow
// 部署的 commit」。workflow 之外的部署途徑（Supabase GitHub 整合、Dashboard、
// 手動 CLI）不寫它——第 7 波正式站 11/26 00:07～11/27 01:23 跑的是新碼、/health
// 卻回舊 sha。
//
// DENO_DEPLOYMENT_ID 由平台注入，格式 `{project_ref}_{function_id}_{version}`
// （Supabase 官方 Edge Functions secrets 文件），每次部署都變，且 version 與
// function_edge_logs 的 `log_attributes['version']` 同號。/health 一併回報，
// 「sha 沒變但版本變了」＝有 workflow 以外的部署。
//
// 格式不符時版本回 null、原字串照回：不猜，留給人判讀。
// ============================================================
export type EdgeVersionInfo = { edgeVersion: number | null; edgeDeploymentId: string };

export function readEdgeVersion(read: (key: string) => string | undefined): EdgeVersionInfo {
  const raw = read('DENO_DEPLOYMENT_ID') ?? '';
  if (!raw) return { edgeVersion: null, edgeDeploymentId: 'unknown' };
  const m = /_(\d+)$/.exec(raw);
  return { edgeVersion: m ? Number(m[1]) : null, edgeDeploymentId: raw };
}
