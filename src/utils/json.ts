/**
 * 轻量 JSON 解析工具（零外部依赖，避免被 store / appUpdate 引用时引入 i18n 循环依赖）。
 * 自动将 15 位以上的 64 位整数 ID 转为字符串，避免 JS Number 精度丢失。
 */
export function parseMaybeJson(value: any): any {
  if (!value) return null;
  if (typeof value === 'object') return value;
  if (typeof value !== 'string') return null;

  const fixed = value.replace(
    /"(?:\\.|[^"\\])*"|(:\s*)([0-9]{15,})(?=\s*[,}\]])/g,
    (match, prefix, digits) => (digits ? `${prefix}"${digits}"` : match),
  );
  try {
    return JSON.parse(fixed);
  } catch {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }
}
