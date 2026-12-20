import { z } from 'zod'
export const modelName = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_./:\[\]-]{0,127}$/)
export function ok(value: any, code = 'validation', status = 400, publicMessage?: string): asserts value {
  if (!value) throw Object.assign(new Error(publicMessage ?? code), { code, status, public: true, publicMessage })
}
