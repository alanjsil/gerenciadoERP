// Globais que o navegador/HTML fornece e que o tsc nao enxerga sozinho.
// Os tipos de rota vem de ./api.d.ts (gerado: npm run gerar:tipos-api). Nao edite aquele arquivo.
import type { paths } from "./api";

declare global {
  /** Contrato comum das rotas de relatorio: { columns, rows, count }. */
  interface ColunasLinhas<L = unknown[]> {
    columns: string[];
    rows: L[];
    count: number;
  }

  /** Query params aceitos por uma rota GET, ex.: ParamsRota<"/api/estoque/saldo">. */
  type ParamsRota<P extends keyof paths> = paths[P] extends { get: { parameters: { query?: infer Q } } } ? NonNullable<Q> : never;

  /** Corpo JSON do 200 de uma rota GET, ex.: RespostaRota<"/api/estoque/saldo"> (so as rotas de contratos_api tem tipo; as demais dao unknown). */
  type RespostaRota<P extends keyof paths> = paths[P] extends {
    get: { responses: { 200: { content: { "application/json": infer R } } } };
  }
    ? R
    : never;

  interface OpcoesFetch extends RequestInit {
    timeoutMs?: number;
  }

  interface MaziApi {
    empresaId(): number;
    setEmpresaId(id: number): void;
    fetchComTimeout(url: string, opcoes?: OpcoesFetch): Promise<Response>;
    esc(texto: unknown): string;
    [outro: string]: any;
  }

  interface Window {
    Mazi: MaziApi;
    Janelas: Record<string, { montar(): void; ativar(): void; desativar(): void; [k: string]: any }>;
    CargaComum: any;
    LoginFocco: any;
    XlsxSimples: any;
    MaziIndex: any;
    WindowManager: any;
    [outro: string]: any;
  }

  const Chart: any;
  const vis: any;
  const Vue: any;
  const TabletApi: any;
  const qrcode: any;
}

export {};
