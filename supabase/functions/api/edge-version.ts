// red 階段 stub：行為未實作
export type EdgeVersionInfo = { edgeVersion: number | null; edgeDeploymentId: string };
export function readEdgeVersion(_read: (key: string) => string | undefined): EdgeVersionInfo {
  return { edgeVersion: null, edgeDeploymentId: 'unknown' };
}
