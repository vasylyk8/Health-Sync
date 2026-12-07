/**
 * Minimal BigQuery client over the REST API (jobs.query), so the server needs no extra dependency.
 * Only used to read the Cloud Billing export, a table of a few MB.
 */

export type BqParam = { name: string; type: 'STRING' | 'DATE' | 'INT64'; value: string };
export type BqRow = Record<string, string | number | null>;

export interface BigQueryRunner {
  query(sql: string, params?: BqParam[]): Promise<BqRow[]>;
}

export class BigQueryError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

interface QueryResponse {
  jobComplete?: boolean;
  jobReference?: { jobId: string; location?: string };
  schema?: { fields: { name: string; type: string }[] };
  rows?: { f: { v: unknown }[] }[];
  pageToken?: string;
}

const convert = (type: string, v: unknown): string | number | null => {
  if (v === null || v === undefined) return null;
  if (type === 'FLOAT' || type === 'FLOAT64' || type === 'INTEGER' || type === 'INT64' || type === 'NUMERIC' || type === 'BIGNUMERIC') return Number(v);
  // Timestamps arrive as seconds since the epoch (a decimal string).
  if (type === 'TIMESTAMP') return Math.round(Number(v) * 1000);
  return String(v);
};

export class RestBigQuery implements BigQueryRunner {
  constructor(private readonly project: string, private readonly token: () => Promise<string>, private readonly location = 'EU', private readonly fetchImpl: typeof fetch = fetch) {}

  private async call(method: 'GET' | 'POST', path: string, body?: object): Promise<QueryResponse> {
    const res = await this.fetchImpl(`https://bigquery.googleapis.com/bigquery/v2/projects/${this.project}${path}`, {
      method, headers: { Authorization: `Bearer ${await this.token()}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({})) as QueryResponse & { error?: { message?: string } };
    if (!res.ok) throw new BigQueryError(res.status, json.error?.message?.slice(0, 200) ?? `BigQuery returned ${res.status}`);
    return json;
  }

  async query(sql: string, params: BqParam[] = []): Promise<BqRow[]> {
    let page = await this.call('POST', '/queries', {
      query: sql, useLegacySql: false, location: this.location, timeoutMs: 60_000, parameterMode: 'NAMED',
      queryParameters: params.map((p) => ({ name: p.name, parameterType: { type: p.type }, parameterValue: { value: p.value } })),
    });
    const jobId = page.jobReference?.jobId;
    for (let i = 0; !page.jobComplete && jobId && i < 10; i++) page = await this.call('GET', `/queries/${jobId}?location=${this.location}&timeoutMs=30000`);
    if (!page.jobComplete) throw new BigQueryError(504, 'BigQuery query did not finish');
    const fields = page.schema?.fields ?? [];
    const out: BqRow[] = [];
    for (;;) {
      for (const r of page.rows ?? []) out.push(Object.fromEntries(fields.map((f, i) => [f.name, convert(f.type, r.f[i]?.v)])));
      if (!page.pageToken || !jobId) break;
      page = await this.call('GET', `/queries/${jobId}?location=${this.location}&pageToken=${encodeURIComponent(page.pageToken)}`);
    }
    return out;
  }
}
