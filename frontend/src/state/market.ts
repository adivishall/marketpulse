import type { Company, Quote, Sector } from "../types/models";

/** Market data shared by the overview pages, company search and order tickets. */
export const market = {
  companies: [] as Company[],
  quotes: [] as Quote[],
  sectors: [] as Sector[],
  historyCount: null as number | null,
  errors: [] as string[],
  quoteOf(id: number | null | undefined): Quote | undefined { return this.quotes.find(q => q.company_id === Number(id)); },
};
