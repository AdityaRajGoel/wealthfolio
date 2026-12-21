import { parseDateTimeInTimezone } from "@wealthfolio/ui";
import i18n from "i18next";
import { Account, Asset, ActivityCreate, Holding, LatestQuoteSnapshot } from "@/lib/types";
import { parseOccSymbol } from "@/lib/occ-symbol";
import { resolveDisplayTimezone } from "@/lib/utils";

export interface WeightedBreakdown {
  name: string;
  weight: number;
}

export interface ParsedAsset extends Asset {
  sectorsList: WeightedBreakdown[];
  countriesList: WeightedBreakdown[];
}

const getDateStringInTimezone = (timezone?: string | null): string => {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: resolveDisplayTimezone(timezone),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = formatter.formatToParts(new Date());
  const year = parts.find((part) => part.type === "year")?.value ?? "";
  const month = parts.find((part) => part.type === "month")?.value ?? "";
  const day = parts.find((part) => part.type === "day")?.value ?? "";
  return `${year}-${month}-${day}`;
};

/** An option's expiration (YYYY-MM-DD): from its metadata, else its OCC symbol. */
export const getOptionExpiration = (asset: Asset): string | null => {
  if (asset.instrumentType !== "OPTION") {
    return null;
  }

  const option = asset.metadata?.option as { expiration?: unknown } | undefined;
  const metadataExpiration =
    typeof option?.expiration === "string" && /^\d{4}-\d{2}-\d{2}$/.test(option.expiration)
      ? option.expiration
      : null;
  const parsedExpiration =
    parseOccSymbol(asset.instrumentSymbol ?? "")?.expiration ??
    parseOccSymbol(asset.displayCode ?? "")?.expiration ??
    parseOccSymbol(asset.id)?.expiration;
  return metadataExpiration ?? parsedExpiration ?? null;
};

/**
 * When an expiry on `day` (YYYY-MM-DD) is recorded: the end of that day, so it
 * also closes contracts opened during it.
 */
export const optionExpiryInstant = (day: string, timezone?: string | null): string =>
  parseDateTimeInTimezone(`${day}T23:59:59`, resolveDisplayTimezone(timezone))?.toISOString() ??
  day;

export const isExpiredOptionAsset = (asset: Asset, timezone?: string | null): boolean => {
  const expiration = getOptionExpiration(asset);
  return !!expiration && expiration < getDateStringInTimezone(timezone);
};

/**
 * The OPTION_EXPIRY activities that close each account's open contracts, long
 * or short. The quantity is the number of contracts, without its sign. An
 * account tracked by holdings takes its positions from its snapshots, which
 * activities do not change, so it gets none, nor does an account not loaded.
 */
export const optionExpiryActivities = (
  holdings: Pick<Holding, "accountId" | "quantity" | "localCurrency">[],
  accounts: Pick<Account, "id" | "trackingMode">[],
  assetId: string,
  activityDate: string,
  newId: () => string,
): ActivityCreate[] =>
  holdings
    .filter(
      (h) =>
        h.quantity !== 0 &&
        accounts.some(
          (account) => account.id === h.accountId && account.trackingMode !== "HOLDINGS",
        ),
    )
    .map((h) => ({
      idempotencyKey: newId(),
      accountId: h.accountId,
      activityType: "ADJUSTMENT",
      subtype: "OPTION_EXPIRY",
      activityDate,
      asset: { id: assetId },
      quantity: String(Math.abs(h.quantity)),
      unitPrice: "0",
      fee: "0",
      currency: h.localCurrency,
    }));

export const isStaleQuote = (snapshot?: LatestQuoteSnapshot, asset?: ParsedAsset): boolean => {
  if (!snapshot || asset?.isActive === false) {
    return true;
  }

  return snapshot.isStale;
};

export const getNoQuoteReasonText = (
  snapshot?: LatestQuoteSnapshot,
  asset?: ParsedAsset,
): string => {
  const reasonKeys: Record<string, string> = {
    MANUAL_PRICING: "manual",
    INACTIVE: "inactive",
    MATURED_BOND: "matured",
    EXPIRED_OPTION: "expired",
    TOO_MANY_ERRORS: "paused",
    PENDING_SYNC: "pending",
    NO_DATA: "no_data",
  };
  const reasonKey = snapshot?.noQuoteReason?.code
    ? reasonKeys[snapshot.noQuoteReason.code]
    : undefined;
  if (reasonKey) return i18n.t(`asset:noQuote.${reasonKey}`);

  if (snapshot?.noQuoteReason?.code === "LAST_ERROR") {
    return i18n.t("common:backendErrors.providerUnavailable");
  }

  if (snapshot?.noQuoteReason?.message) {
    return i18n.t("asset:noQuote.no_data");
  }

  if (asset?.quoteMode === "MANUAL") {
    return i18n.t("asset:noQuote.manual");
  }

  if (asset?.isActive === false) {
    return i18n.t("asset:noQuote.inactive");
  }

  return i18n.t("asset:noQuote.no_data");
};

const normalizeWeight = (weight: unknown): number => {
  if (weight === null || weight === undefined) {
    return 0;
  }
  if (typeof weight === "number") {
    return Number.isNaN(weight) ? 0 : weight;
  }
  if (typeof weight !== "string") {
    return 0;
  }
  const parsed = parseFloat(weight.replace("%", ""));
  if (Number.isNaN(parsed)) {
    return 0;
  }
  return parsed;
};

const parseJsonBreakdown = (value?: string | null): WeightedBreakdown[] => {
  // Handle null, undefined, empty string, or non-string values
  if (!value || typeof value !== "string" || value.trim() === "" || value === "null") {
    return [];
  }

  try {
    const parsed = JSON.parse(value);
    // Ensure parsed is an array
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .map((item) => ({ name: item.name?.trim() ?? "", weight: normalizeWeight(item.weight) }))
      .filter((item) => item.name);
  } catch {
    // Silently return empty array for invalid JSON
    return [];
  }
};

export const formatBreakdownTags = (items: WeightedBreakdown[]): string[] =>
  items.map(
    (item) => `${item.name}:${item.weight <= 1 ? (item.weight * 100).toFixed(0) : item.weight}%`,
  );

export const tagsToBreakdown = (values: string[]): WeightedBreakdown[] =>
  values
    .map((value) => {
      const [rawName, rawWeight] = value.split(":");
      const name = rawName?.trim();
      if (!name) return null;
      const cleanedWeight = rawWeight?.replace("%", "").trim();
      const weight = cleanedWeight ? parseFloat(cleanedWeight) : 0;
      return {
        name,
        weight: Number.isFinite(weight) ? weight : 0,
      };
    })
    .filter(Boolean) as WeightedBreakdown[];

export const toParsedAsset = (asset: Asset): ParsedAsset => {
  // Legacy data is in metadata.legacy (for migration purposes)
  // New data should come from taxonomies
  const legacy = asset.metadata?.legacy as
    | {
        sectors?: string | null;
        countries?: string | null;
      }
    | undefined;

  return {
    ...asset,
    sectorsList: parseJsonBreakdown(legacy?.sectors ?? null),
    countriesList: parseJsonBreakdown(legacy?.countries ?? null),
  };
};
