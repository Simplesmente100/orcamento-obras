import { afterEach, describe, expect, it, vi } from "vitest";
import { DEMO_BASES, SINAPI_REF_2026_11 } from "../../data/demoBases";
import {
  BR_UFS,
  apiGetCompositionItems,
  apiSearchCompositions,
  apiSearchItems,
} from "../apiClient";
import { getCloudBasesStatus } from "../cloudApi";

describe("SINAPI 2026-11 Real Integration", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("expõe o recorte real SINAPI 2026-11 em DEMO_BASES com preços e itens analíticos reais", () => {
    const sinapi = DEMO_BASES.find((b) => b.source_key === "sinapi");
    expect(sinapi).toBeDefined();
    expect(sinapi!.references[0].reference_key).toBe(SINAPI_REF_2026_11);
    expect(sinapi!.references[0].reference_code).toBe("2026-11");

    const cimento = sinapi!.items.find(
      (i) => i.reference_key === SINAPI_REF_2026_11 && i.code === "1379"
    );
    expect(cimento?.description).toContain("CIMENTO");
    const cimentoPriceCe = sinapi!.item_prices.find(
      (p) =>
        p.reference_key === SINAPI_REF_2026_11 &&
        p.code === "1379" &&
        p.region === "CE" &&
        p.regime === "SEM_DESONERACAO"
    );
    expect(cimentoPriceCe?.unit_price).toBe("0.87");

    const pedreiroPriceCe = sinapi!.composition_prices.find(
      (p) =>
        p.reference_key === SINAPI_REF_2026_11 &&
        p.code === "88309" &&
        p.region === "CE" &&
        p.regime === "SEM_DESONERACAO"
    );
    expect(pedreiroPriceCe?.base_unit_cost).toBe("32.77");

    const pedreiroItems = sinapi!.composition_items.filter(
      (ci) => ci.reference_key === SINAPI_REF_2026_11 && ci.composition_code === "88309"
    );
    expect(pedreiroItems.length).toBe(9);
    expect(BR_UFS.length).toBe(27);
  });

  it("envia Bearer token e extrai items paginados da API SINAPI em nuvem", async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      expect(headers["Authorization"]).toBe("Bearer tok-sinapi-123");

      if (url.includes("/api/bases/catalog/status")) {
        return new Response(
          JSON.stringify({
            storage_mode: "sqlite_per_source",
            sources_count: 2,
            total_items: 5044,
            total_compositions: 10761,
            latest_reference_key: "2026-11|BR|ALL",
            last_sync_at: "2026-12-28T04:19:41Z",
            sources: [
              {
                source_key: "sinapi",
                display_name: "SINAPI (CAIXA/IBGE)",
                region: "BR",
                reference_code: "2026-11",
                latest_reference_key: "2026-11|BR|ALL",
                items_count: 5038,
                compositions_count: 10757,
                updated_at: "2026-12-28T04:19:41Z",
              },
            ],
          }),
          { status: 200 }
        );
      }

      if (url.includes("/api/bases/sinapi/items")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                code: "1379",
                description: "CIMENTO PORTLAND COMPOSTO CP II-32",
                unit: "KG",
                region: "CE",
                regime: "SEM_DESONERACAO",
                locality: "FORTALEZA",
                unit_price: "0.87",
                price_status: "AVAILABLE",
              },
            ],
            next_cursor: null,
            limit: 50,
            offset: 0,
            count: 1,
          }),
          { status: 200 }
        );
      }

      if (url.includes("/api/bases/sinapi/compositions/88309/items")) {
        return new Response(
          JSON.stringify([
            {
              sequence_no: 1,
              item_type: "COMPOSICAO",
              item_code: "95371",
              description: "CURSO DE CAPACITAÇÃO",
              unit: "H",
              coefficient: "1",
            },
          ]),
          { status: 200 }
        );
      }

      return new Response(
        JSON.stringify({
          items: [
            {
              code: "88309",
              description: "PEDREIRO COM ENCARGOS COMPLEMENTARES",
              unit: "H",
              region: "CE",
              regime: "SEM_DESONERACAO",
              base_unit_cost: "32.77",
              price_status: "AVAILABLE",
              as_percent: "0",
            },
          ],
          next_cursor: null,
          limit: 50,
          offset: 0,
          count: 1,
        }),
        { status: 200 }
      );
    });

    vi.stubGlobal("fetch", fetchMock);

    const status = await getCloudBasesStatus("https://orcaobras-api.vercel.app", "tok-sinapi-123");
    expect(status.sources[0].items_count).toBe(5038);
    expect(status.sources[0].compositions_count).toBe(10757);

    const items = await apiSearchItems(
      "https://orcaobras-api.vercel.app",
      "sinapi",
      { reference_key: SINAPI_REF_2026_11, region: "CE", regime: "SEM_DESONERACAO", q: "CIMENTO" },
      "tok-sinapi-123"
    );
    expect(items[0].code).toBe("1379");
    expect(items[0].unit_price).toBe("0.87");

    const comps = await apiSearchCompositions(
      "https://orcaobras-api.vercel.app",
      "sinapi",
      { reference_key: SINAPI_REF_2026_11, region: "CE", regime: "SEM_DESONERACAO", q: "PEDREIRO" },
      "tok-sinapi-123"
    );
    expect(comps[0].code).toBe("88309");
    expect(comps[0].base_unit_cost).toBe("32.77");

    const compItems = await apiGetCompositionItems(
      "https://orcaobras-api.vercel.app",
      "sinapi",
      "88309",
      SINAPI_REF_2026_11,
      "tok-sinapi-123"
    );
    expect(compItems).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});
