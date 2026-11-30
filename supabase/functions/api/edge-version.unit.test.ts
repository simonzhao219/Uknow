// ============================================================
// readEdgeVersion —— /health 回報 Edge 自身版本（第 8 波 S1；R7 P1-1）
//
// DEPLOY_SHA 只有 deploy-supabase workflow 會寫；Supabase GitHub 整合或
// Dashboard 部署不寫，於是線上換了碼、/health 仍回舊 sha（第 7 波
// 11/26 00:07～11/27 01:23 這段 sha 比對失準）。平台注入的
// DENO_DEPLOYMENT_ID（`{project_ref}_{function_id}_{version}`，Supabase
// 官方 Edge Functions secrets 文件）每次部署都會變、且與 function_edge_logs
// 的 version 同號——不論誰部署的都看得出換版。
// ============================================================
import { assertEquals } from 'jsr:@std/assert@1';
import { readEdgeVersion } from './edge-version.ts';

const env = (vars: Record<string, string>) => (key: string) => vars[key];

Deno.test('readEdgeVersion：平台格式的 DENO_DEPLOYMENT_ID 解析出版本號', () => {
  const info = readEdgeVersion(
    env({ DENO_DEPLOYMENT_ID: 'uhtwwxtazwqnlbejhprl_6f1c2d3e-aaaa-bbbb-cccc-1234567890ab_248' }),
  );
  assertEquals(info.edgeVersion, 248);
  assertEquals(
    info.edgeDeploymentId,
    'uhtwwxtazwqnlbejhprl_6f1c2d3e-aaaa-bbbb-cccc-1234567890ab_248',
  );
});

Deno.test('readEdgeVersion：沒有 DENO_DEPLOYMENT_ID（本機與測試）時回 null 與 unknown', () => {
  assertEquals(readEdgeVersion(env({})), { edgeVersion: null, edgeDeploymentId: 'unknown' });
  assertEquals(readEdgeVersion(env({ DENO_DEPLOYMENT_ID: '' })), {
    edgeVersion: null,
    edgeDeploymentId: 'unknown',
  });
});

Deno.test('readEdgeVersion：格式不符時版本回 null、原字串照回（不猜）', () => {
  for (const raw of ['abc', 'ref_fn_', 'ref_fn_v12', 'ref_fn_-3', 'ref_fn_1.5']) {
    const info = readEdgeVersion(env({ DENO_DEPLOYMENT_ID: raw }));
    assertEquals(info.edgeVersion, null, raw);
    assertEquals(info.edgeDeploymentId, raw);
  }
});
