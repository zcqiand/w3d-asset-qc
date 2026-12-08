/** HTML 转义：面板/报告内插服务端字符串（读数/详情/缺陷/建议/红线表 basis）前的统一防线（案例二同款单一实现）。 */
export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
