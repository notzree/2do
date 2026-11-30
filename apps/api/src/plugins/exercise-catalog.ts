// Fitness owns these IDs, labels and categories. Provider names and planner vocabulary
// can change independently without changing the exercise saved on an activity.
type Kind = "cardio" | "strength" | "sport" | "mobility" | "mixed" | "other";
type Exercise = { label: string; kind: Kind; aliases: string[]; family?: string };
const exercise = (
  label: string,
  kind: Kind,
  aliases: string[] = [],
  family?: string,
): Exercise => ({ label, kind, aliases, family });

export const exercises = {
  walk: exercise("Walking", "cardio", ["walk", "walking"]),
  "treadmill-walk": exercise("Treadmill walk", "cardio", ["treadmill walk"], "walk"),
  run: exercise("Running", "cardio", ["run", "running", "jog", "jogging"]),
  "trail-run": exercise("Trail run", "cardio", ["trail run"], "run"),
  treadmill: exercise("Treadmill", "cardio"),
  cycling: exercise("Cycling", "cardio", ["bike", "ride", "biking", "bicycle", "cycling"]),
  "indoor-cycling": exercise(
    "Indoor cycling",
    "cardio",
    ["spin", "spinning", "stationary bike"],
    "cycling",
  ),
  swim: exercise("Swimming", "cardio", ["swim", "swimming"]),
  hike: exercise("Hiking", "cardio", ["hike", "hiking"]),
  row: exercise("Rowing", "cardio", ["row", "rowing"]),
  weights: exercise(
    "Weightlifting",
    "strength",
    ["weights", "lifting", "weightlifting"],
    "strength",
  ),
  strength: exercise("Strength training", "strength", ["strength training"]),
  yoga: exercise("Yoga", "mobility"),
  stretch: exercise("Stretching", "mobility", ["stretch"]),
  pilates: exercise("Pilates", "mobility"),
  elliptical: exercise("Elliptical", "cardio"),
  dance: exercise("Dance", "cardio", ["dancing"]),
  hiit: exercise("HIIT", "mixed"),
  soccer: exercise("Soccer", "sport"),
  basketball: exercise("Basketball", "sport"),
  tennis: exercise("Tennis", "sport"),
  badminton: exercise("Badminton", "sport"),
  volleyball: exercise("Volleyball", "sport"),
  hockey: exercise("Hockey", "sport"),
  pickleball: exercise("Pickleball", "sport"),
  squash: exercise("Squash", "sport"),
  softball: exercise("Softball", "sport"),
  baseball: exercise("Baseball", "sport"),
  golf: exercise("Golf", "sport"),
  football: exercise("American football", "sport", ["football"]),
  rugby: exercise("Rugby", "sport"),
  boxing: exercise("Boxing", "sport"),
  climbing: exercise("Climbing", "sport"),
  skiing: exercise("Skiing", "sport"),
  skating: exercise("Skating", "sport"),
  snowboarding: exercise("Snowboarding", "sport"),
  "martial-arts": exercise("Martial arts", "sport"),
  "jump-rope": exercise("Jump rope", "cardio", ["skipping", "jumping rope"]),
  "stair-climbing": exercise("Stair climbing", "cardio"),
  aerobics: exercise("Aerobics", "cardio"),
  "circuit-training": exercise("Circuit training", "mixed"),
  workout: exercise("Workout", "mixed"),
  other: exercise("Other activity", "other"),
} satisfies Record<string, Exercise>;
type ExerciseId = keyof typeof exercises;

// Google Health v4 ExerciseType -> Fitness exercise. Keep unrecognised provider
// activities readable under "other" until they have their own catalog entry.
const googleTypes: Record<string, ExerciseId> = {
  WALKING: "walk",
  INCLINE_WALK: "walk",
  NORDIC_WALKING: "walk",
  WALK_WITH_WEIGHTS: "walk",
  STROLLER_WALK: "walk",
  TREADMILL_WALK: "treadmill-walk",
  RUNNING: "run",
  INCLINE_RUN: "run",
  TRAIL_RUN: "trail-run",
  TREADMILL: "treadmill",
  BIKING: "cycling",
  CYCLING: "cycling",
  OUTDOOR_BIKE: "cycling",
  MOUNTAIN_BIKE: "cycling",
  ELECTRIC_BIKE: "cycling",
  STATIONARY_BIKE: "indoor-cycling",
  SPINNING: "indoor-cycling",
  ASSAULT_BIKE: "indoor-cycling",
  SWIMMING: "swim",
  SWIMMING_OPEN_WATER: "swim",
  SWIMMING_POOL: "swim",
  HIKING: "hike",
  BACKPACKING: "hike",
  ROWING: "row",
  ROWING_MACHINE: "row",
  WEIGHTLIFTING: "weights",
  WEIGHT_MACHINES: "weights",
  WEIGHTS: "weights",
  FREE_WEIGHTS: "weights",
  STRENGTH_TRAINING: "strength",
  FUNCTIONAL_STRENGTH_TRAINING: "strength",
  BODY_WEIGHT: "strength",
  YOGA: "yoga",
  YOGA_BIKRAM: "yoga",
  YOGA_HATHA: "yoga",
  YOGA_POWER: "yoga",
  YOGA_VINYASA: "yoga",
  STRETCHING: "stretch",
  PILATES: "pilates",
  ELLIPTICAL: "elliptical",
  DANCING: "dance",
  HIIT: "hiit",
  TABATA_WORKOUT: "hiit",
  BADMINTON: "badminton",
  VOLLEYBALL: "volleyball",
  VOLLEYBALL_BEACH: "volleyball",
  WATER_VOLLEYBALL: "volleyball",
  HOCKEY: "hockey",
  FIELD_HOCKEY: "hockey",
  PICKELBALL: "pickleball",
  PICKLEBALL: "pickleball",
  SQUASH: "squash",
  SOFTBALL: "softball",
  BASEBALL: "baseball",
  GOLF: "golf",
  FOOTBALL_AMERICAN: "football",
  RUGBY: "rugby",
  BOXING: "boxing",
  CLIMBING: "climbing",
  INDOOR_CLIMBING: "climbing",
  ROCK_CLIMBING: "climbing",
  SKIING: "skiing",
  CROSS_COUNTRY_SKI: "skiing",
  SKATING: "skating",
  ICE_SKATING: "skating",
  SNOWBOARDING: "snowboarding",
  MARTIAL_ARTS: "martial-arts",
  JUMPING_ROPE: "jump-rope",
  STAIRCLIMBER: "stair-climbing",
  AEROBIC_WORKOUT: "aerobics",
  CIRCUIT_TRAINING: "circuit-training",
  POWERLIFTING: "weights",
  CALISTHENICS: "strength",
  CORE_TRAINING: "strength",
  POWER_WALKING: "walk",
  SOCCER: "soccer",
  BASKETBALL: "basketball",
  TENNIS: "tennis",
  WORKOUT: "workout",
};

const names = new Map<string, ExerciseId>();
for (const id of Object.keys(exercises) as ExerciseId[]) {
  const entry = exercises[id];
  for (const name of [id, entry.label, ...entry.aliases]) names.set(name.toLowerCase(), id);
}
export function namedExercise(activity: string) {
  return names.get(activity.toLowerCase().trim());
}

export function googleExercise(activity: string) {
  const type = activity.toUpperCase().replaceAll(" ", "_");
  const id = Object.hasOwn(googleTypes, type)
    ? googleTypes[type]
    : (namedExercise(activity.replaceAll("_", " ")) ?? "other");
  const entry = exercises[id];
  const label =
    id === "other" && !["OTHER", "EXERCISE_TYPE_UNSPECIFIED"].includes(type)
      ? activity[0].toUpperCase() + activity.slice(1).replaceAll("_", " ").toLowerCase()
      : entry.label;
  const family = entry.family as ExerciseId | undefined;
  const aliases = [
    label.toLowerCase(),
    activity.toLowerCase(),
    ...entry.aliases,
    ...(family ? exercises[family].aliases : []),
  ];
  return { id, label, kind: entry.kind, family: family ?? id, aliases };
}
