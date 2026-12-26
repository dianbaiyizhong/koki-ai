/** 召唤兽图谱资源 URL 与帧规格工具。 */
import type { AtlasForm, AtlasFrameSpec, AtlasPet } from '../../shared/types'

export const DEFAULT_ACTION_ORDER = ['站立', '行走', '施法', '攻击', '倒地']
export const DEFAULT_VARIANT_ORDER = ['普通', '变异', '三星变异']

/** 把相对路径按段编码，兼容中文目录名。 */
export function assetUrl(baseUrl: string, relPath: string): string {
  const encoded = relPath
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/')
  return `${baseUrl.replace(/\/$/, '')}/${encoded}`
}

export function frameCount(spec?: AtlasFrameSpec | null): number {
  if (!spec) return 0
  return spec.count ?? spec.files?.length ?? 0
}

export function frameName(spec: AtlasFrameSpec, index: number): string | null {
  if (spec.files) return spec.files[index] ?? null
  if (spec.prefix === undefined || spec.width === undefined || spec.start === undefined) return null
  return `${spec.prefix}${String(spec.start + index).padStart(spec.width, '0')}.png`
}

export function frameUrl(
  baseUrl: string,
  form: AtlasForm,
  variant: string,
  action: string,
  index: number,
): string | null {
  const spec = form.variants[variant]?.[action]
  if (!spec) return null
  const name = frameName(spec, index)
  if (!name) return null
  return assetUrl(baseUrl, `${form.key}/${variant}/${action}/${name}`)
}

/** 按优先级挑选实际存在的变体 / 动作。 */
export function pickVariant(form: AtlasForm, preferred?: string): string {
  if (preferred && form.variants[preferred]) return preferred
  return DEFAULT_VARIANT_ORDER.find((v) => form.variants[v]) ?? Object.keys(form.variants)[0] ?? ''
}

export function pickAction(form: AtlasForm, variant: string, preferred?: string): string {
  const actions = form.variants[variant] ?? {}
  if (preferred && actions[preferred]) return preferred
  return DEFAULT_ACTION_ORDER.find((a) => actions[a]) ?? Object.keys(actions)[0] ?? ''
}

export function availableActions(form: AtlasForm, variant: string): string[] {
  const actions = form.variants[variant] ?? {}
  return DEFAULT_ACTION_ORDER.filter((a) => actions[a])
}

export function availableVariants(form: AtlasForm): string[] {
  return DEFAULT_VARIANT_ORDER.filter((v) => form.variants[v])
}

/** 召唤兽列表展示用的简短分类标签。 */
export function petBadge(pet: AtlasPet): string {
  return [pet.category, pet.subcat].filter(Boolean).join(' · ')
}

export function formatNumber(n: number): string {
  return n.toLocaleString('zh-CN')
}
