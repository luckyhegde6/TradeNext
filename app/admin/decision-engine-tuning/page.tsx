import type { Metadata } from "next";
import DecisionEngineTuningClient from "@/app/components/decision-engine-tuning/DecisionEngineTuningClient";

export const metadata: Metadata = {
  title: "Decision Engine Tuning",
};

// Server wrapper only: data comes from the admin APIs, never from Prisma here.
export default function DecisionEngineTuningPage() {
  return <DecisionEngineTuningClient />;
}
