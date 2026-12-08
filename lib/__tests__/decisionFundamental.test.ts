import { runFundamentalAnalysis } from "@/lib/services/decision/fundamental";

jest.mock("@/lib/services/companyService", () => ({
  getCompanyData: jest.fn().mockResolvedValue({}),
}));

jest.mock("@/lib/services/fscore-service", () => ({
  getFinancialScore: jest.fn().mockResolvedValue({ score: 8, unrelated: true }),
}));

describe("runFundamentalAnalysis", () => {
  test("does not invent marginTrend just because getFinancialScore returned an object", async () => {
    const out = await runFundamentalAnalysis("RELIANCE");
    expect(out.marginTrend).toBeUndefined();
  });
});
