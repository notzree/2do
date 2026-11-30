export function appEnvironment(value: string | undefined): "development" | "production" {
  return value === "development" ? "development" : "production";
}
