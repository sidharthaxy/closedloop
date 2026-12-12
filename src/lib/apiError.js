// An HTTP failure from a Jira or Confluence REST call, with the product's own error text.

export class ApiError extends Error {
  constructor(product, status, body, what) {
    const detail = ApiError.detail(body);
    super(`${product} ${what ?? 'request'} failed (${status})${detail ? `: ${detail}` : ''}`);
    this.product = product;
    this.status = status;
    this.body = body;
  }

  static detail(body) {
    if (!body) return '';
    if (typeof body === 'string') return body.slice(0, 300);
    const parts = [...(body.errorMessages ?? []), ...Object.values(body.errors ?? {})];
    if (body.message) parts.push(body.message);
    if (Array.isArray(body.errors)) parts.push(...body.errors.map((e) => e.title ?? e.detail ?? JSON.stringify(e)));
    return parts.filter((x) => typeof x === 'string').join('; ').slice(0, 300);
  }
}
