import { z } from "zod";

const numericField = (min: number, max: number) =>
  z.preprocess((value) => typeof value === "string" && value.trim() === "" ? undefined : value,
    z.coerce.number({ error: "Enter a number." }).min(min, `Enter at least ${min}.`).max(max, `Enter at most ${max}.`));

export const recommendationSchema = z.object({
  N: numericField(0, 500),
  P: numericField(0, 500),
  K: numericField(0, 500),
  temperature: numericField(-10, 60),
  humidity: numericField(0, 100),
  ph: numericField(0, 14),
  rainfall: numericField(0, 5000),
});

export type RecommendationForm = z.infer<typeof recommendationSchema>;

export function recommendationMatches(inputs: RecommendationForm, current: unknown) {
  const parsed = recommendationSchema.safeParse(current);
  return parsed.success && Object.keys(inputs).every((field) => {
    const key = field as keyof RecommendationForm;
    return parsed.data[key] === inputs[key];
  });
}
