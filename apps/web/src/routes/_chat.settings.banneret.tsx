import { createFileRoute } from "@tanstack/react-router";
import { FeatureSettings } from "../banneret/FeatureSettings";

export const Route = createFileRoute("/_chat/settings/banneret")({ component: FeatureSettings });
