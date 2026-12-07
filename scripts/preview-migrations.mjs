export async function synchronizePreviewMigrations({
  migrationNames,
  readHistory,
  createHistory,
  findLegacyApplied,
  markApplied,
  finalizeHistory,
  applyMigration,
}) {
  let applied = await readHistory();

  if (applied === null) {
    await createHistory();
    const legacyApplied = await findLegacyApplied();
    for (const migrationName of legacyApplied) {
      if (migrationNames.includes(migrationName)) {
        await markApplied(migrationName);
      }
    }
    await finalizeHistory();
    applied = new Set(legacyApplied);
  }

  const appliedNow = [];
  for (const migrationName of migrationNames) {
    if (applied.has(migrationName)) continue;
    await applyMigration(migrationName);
    applied.add(migrationName);
    appliedNow.push(migrationName);
  }

  return appliedNow;
}
