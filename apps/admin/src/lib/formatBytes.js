export function formatBytes(bytes, language) {
  const units = ['B', 'KB', 'MB', 'GB']
  let value = Number(bytes) || 0
  let index = 0
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1 }
  return `${new Intl.NumberFormat(language, { maximumFractionDigits: index ? 1 : 0 }).format(value)} ${units[index]}`
}
