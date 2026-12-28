const { MongoClient } = require("mongodb");

(async () => {
  const mode = process.argv[2] || "open"; // open | restore
  const client = new MongoClient("mongodb://localhost:27017");
  await client.connect();
  const db = client.db("public_finance_afta");
  const col = db.collection("system_settings");
  const doc = await col.findOne({ key: "security_policy" });
  const policy = doc?.value || {};
  const sep = policy.sessionEstablishmentPreventionPolicy || {};
  if (mode === "open") {
    sep.allowedStartTime = "00:00";
    sep.allowedEndTime = "23:59";
  } else {
    sep.allowedStartTime = "07:00";
    sep.allowedEndTime = "23:30";
  }
  sep.enableLoginTimeWindow = true;
  policy.sessionEstablishmentPreventionPolicy = sep;
  await col.updateOne({ key: "security_policy" }, { $set: { value: policy, updatedAt: new Date().toISOString() } }, { upsert: true });
  console.log(mode, "->", sep.allowedStartTime, sep.allowedEndTime);
  await client.close();
})();
