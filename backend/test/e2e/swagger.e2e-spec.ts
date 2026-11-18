import { readFileSync } from 'fs';
import { resolve } from 'path';
import { parseCsv } from '../../src/seed/seed.service';
import { Harness, createHarness, newAgent } from './harness';

interface OpenApiDoc {
  paths: Record<string, Record<string, { summary?: string; tags?: string[] }>>;
  components: { securitySchemes: Record<string, unknown> };
  tags?: Array<{ name: string }>;
}

describe('Swagger audit (P1 mandatory surface)', () => {
  let harness: Harness;
  let document: OpenApiDoc;

  const csvRows = parseCsv(
    readFileSync(resolve(__dirname, '..', '..', '..', 'docs', 'api', 'endpoints.csv'), 'utf8'),
  );
  const p1Mandatory = csvRows.filter(
    (row) =>
      row.owner === 'P1' &&
      (row.class === 'section8-mandatory' || row.class === 'added-mandatory'),
  );

  beforeAll(async () => {
    harness = await createHarness();
    const res = await newAgent(harness).get('/api/docs-json').expect(200);
    document = res.body as OpenApiDoc;
  });

  afterAll(async () => {
    await harness?.close();
  });

  it('serves Swagger UI at /api/docs', async () => {
    const res = await newAgent(harness).get('/api/docs').expect(200);
    expect(res.text).toMatch(/swagger/i);
  });

  it('matches the 13 mandatory P1 routes from endpoints.csv', () => {
    expect(p1Mandatory).toHaveLength(13);
  });

  it.each(p1Mandatory.map((row) => [`${row.method} ${row.path}`, row] as const))(
    '%s is documented with its requirement ID and a declared tag',
    (_label, row) => {
      const openApiPath = row.path.replace(/:([A-Za-z]+)/g, '{$1}');
      const operation = document.paths[openApiPath]?.[row.method.toLowerCase()];
      expect(operation).toBeDefined();

      const ids = row.requirements.split(',').map((id) => id.trim());
      expect(ids.some((id) => operation?.summary?.includes(id))).toBe(true);
      expect(operation?.tags?.length).toBeGreaterThan(0);

      const declaredTags = new Set((document.tags ?? []).map((tag) => tag.name));
      for (const tag of operation?.tags ?? []) {
        expect(declaredTags.has(tag)).toBe(true);
      }
    },
  );

  it('uses cookie authentication named access and no bearer scheme (ADR-0006)', () => {
    expect(document.components.securitySchemes.access).toMatchObject({
      type: 'apiKey',
      in: 'cookie',
      name: 'access',
    });
    expect(JSON.stringify(document.components.securitySchemes)).not.toMatch(/bearer/i);
  });

  it('exposes no undocumented routes under P1 prefixes', () => {
    const contractSet = new Set(
      csvRows.map((row) => `${row.method} ${row.path.replace(/:([A-Za-z]+)/g, '{$1}')}`),
    );
    const p1Prefix = (path: string) =>
      /^\/api\/(auth|users|reference|admin\/users)(\/|$)/.test(path);

    const documented = Object.entries(document.paths)
      .filter(([path]) => p1Prefix(path))
      .flatMap(([path, ops]) => Object.keys(ops).map((method) => `${method.toUpperCase()} ${path}`));

    // 13 P1 routes plus P8's GET /api/reference/exchange-rates (ITN-18), which
    // lives under the reference prefix by contract (docs/api/endpoints.csv).
    expect(documented.length).toBe(14);
    expect(documented.filter((route) => !contractSet.has(route))).toEqual([]);
  });
});
