import { badRequest } from './errors.js';

/** Parse `data` with a zod schema or throw a 400 listing the field errors. */
export function parse(schema, data) {
  const r = schema.safeParse(data ?? {});
  if (!r.success) {
    const fields = {};
    for (const issue of r.error.issues) fields[issue.path.join('.') || '_'] = issue.message;
    const first = Object.entries(fields)[0];
    throw badRequest(first ? `${first[0]}: ${first[1]}` : 'Invalid request', { fields });
  }
  return r.data;
}
