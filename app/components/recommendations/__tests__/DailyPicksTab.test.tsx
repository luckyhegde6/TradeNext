import { render, screen, fireEvent } from "@testing-library/react";
import DailyPicksTab from "../DailyPicksTab";

jest.mock("../RecommendationCard", () => ({
  __esModule: true,
  default: ({ symbol }: { symbol: string }) => <div data-testid="pick-card">{symbol}</div>,
}));

const holdStock = (symbol: string) => ({
  symbol, price: 100, change: 0, changePercent: 0, volume: 1000,
  screenerAttribution: ["Momentum"], screenerCount: 1,
  aiRecommendation: "HOLD", confidence: 50, targetPrice: null, stopLoss: null,
  timeHorizon: "medium", reasoning: "", riskFactors: [], createdAt: new Date().toISOString(),
});

describe("DailyPicksTab all-HOLD run", () => {
  it("explains that no actionable picks exist and offers a one-click HOLD view", () => {
    render(
      <DailyPicksTab
        stocks={[holdStock("AAA"), holdStock("BBB")]}
        runDate={new Date().toISOString()}
        loading={false}
      />,
    );
    const notice = screen.getByTestId("no-actionable-notice");
    expect(notice).toHaveTextContent("No actionable BUY/SELL picks");
    expect(notice).toHaveTextContent("2 analysed stocks");
    expect(screen.queryByTestId("pick-card")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /View HOLDs/i }));
    expect(screen.getAllByTestId("pick-card")).toHaveLength(2);
  });

  it("keeps the existing wording when actionable picks exist", () => {
    const actionable = { ...holdStock("CCC"), aiRecommendation: "BUY", confidence: 70 };
    render(
      <DailyPicksTab
        stocks={[actionable, holdStock("DDD")]}
        runDate={new Date().toISOString()}
        loading={false}
      />,
    );
    expect(screen.queryByTestId("no-actionable-notice")).toBeNull();
    expect(screen.getByText(/after filters/)).toBeTruthy();
  });
});
