// Seeds admin-managed categories from the legacy CategoryEnum values and
// backfills Listing.categoryId from Listing.legacyCategory (the old enum column).
// Safe to run repeatedly — upserts by slug, only backfills listings that have
// no category yet.
//
// Run with: pnpm prisma:seed   (requires `pnpm prisma generate` first)

import "dotenv/config";
import { PrismaClient } from "../generated/prisma/client";
import { PrismaMariaDb } from "@prisma/adapter-mariadb";

// legacy enum value -> [slug, label]
const SEED_CATEGORIES: Array<[string, string, string]> = [
  ["ELECTRONICS", "electronics", "Electronics"],
  ["FASHION", "fashion", "Fashion"],
  ["HOME", "home-garden", "Home & Garden"],
  ["TOYS", "toys-games", "Toys & Games"],
  ["BOOKS", "books", "Books"],
  ["SPORTS", "sports", "Sports"],
  ["OTHER", "other", "Other"],
];

async function main() {
  const adapter = new PrismaMariaDb(process.env.DATABASE_URL ?? "");
  const prisma = new PrismaClient({ adapter });

  console.log("Seeding categories...");
  const idByLegacy: Record<string, string> = {};

  for (let i = 0; i < SEED_CATEGORIES.length; i++) {
    const [legacy, slug, label] = SEED_CATEGORIES[i];
    const category = await prisma.category.upsert({
      where: { slug },
      update: { label, order: i, active: true },
      create: { slug, label, order: i, active: true },
    });
    idByLegacy[legacy] = category.id;
  }
  console.log(`  ${SEED_CATEGORIES.length} categories ready`);

  let backfilled = 0;
  for (const [legacy, slug] of SEED_CATEGORIES) {
    const result = await prisma.listing.updateMany({
      where: { legacyCategory: legacy as any, categoryId: null },
      data: { categoryId: idByLegacy[slug] },
    });
    backfilled += result.count;
  }
  console.log(`  ${backfilled} listings backfilled from legacy categories`);

  // Migrate the deprecated dual-price model (base + discountedPrice) to the
  // single-price model: active discounts become the real price, the old base
  // is kept as previousPrice for the "was" strikethrough. Idempotent.
  const repriced = await prisma.$executeRaw`
    UPDATE Listing
    SET previousPrice = price,
        price = discountedPrice,
        priceChangedAt = NOW(),
        discountedPrice = NULL
    WHERE discountedPrice IS NOT NULL
  `;
  if (repriced > 0) console.log(`  ${repriced} discounted listings migrated to the single-price model`);

  await prisma.$disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
