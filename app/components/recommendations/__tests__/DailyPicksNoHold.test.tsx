import { render, screen } from "@testing-library/react";
import DailyPicksTab from "../DailyPicksTab";

jest.mock("../RecommendationCard", () => ({
  __esModule: true,
  default: ({ symbol, aiRecommendation }: { symbol: string; aiRecommendation: string }) => (
    <div data-testid="pick-card">{symbol} {aiRecommendation}</div>
  ),
}));

const stock = (symbol: string, verdict: string) => ({
  symbol, price: 100, change: 0, changePercent: 0, volume: 1000,
  screenerAttribution: ["Momentum"], screenerCount: 1,
  aiRecommendation: verdict, confidence: 60, targetPrice: 110, stopLoss: 95,
  timeHorizon: "medium", reasoning: "", riskFactors: [], createdAt: new Date().toISOString(),
});

describe("DailyPicksTab — no HOLD in daily recommendations", () => {
  it("renders only BUY/SELL cards and no HOLD section", () => {
    render(
      <DailyPicksTab
        stocks={[stock("AAA", "BUY"), stock("BBB", "SELL"), stock("CCC", "HOLD")]}
        runDate={new Date().toISOString()}
        loading={false}
      />,
    );
    const cards = screen.getAllByTestId("pick-card").map((el) => el.textContent);
    expect(cards).toHaveLength(2);
    expect(cards.join(" ")).toContain("AAA");
    expect(cards.join(" ")).toContain("BBB");
    expect(cards.join(" ")).not.toContain("HOLD");
    expect(screen.queryByText(/HOLDs \(/)).toBeNull();
    expect(screen.queryByText(/Hold/)).toBeNull();
  });
});
