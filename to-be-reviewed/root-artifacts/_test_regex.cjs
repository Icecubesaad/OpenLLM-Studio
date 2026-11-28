const tests = [
  "{",
  "{\n",
  "{\n  ",
  "{\n  \"",
  "{\n  \"n",
  "{\n  \"name",
  "{\n  \"name\"",
  "{\n  \"name\":",
  "{\n  \"name\": ",
  "{\n  \"name\": \"w",
  "{\n  \"name\": \"write_file\"",
  "{\"t",
  "{\"tool",
  "{\"note\"", // this should also match initially, but once it gets a value like {"note": "hi", it will fail
  "{\"note\": \"hi\"",
  "{\"name\": \"write_file\", ", // this will be caught by the main regex usually, but let's test
];

const regex = /^\{\s*(?:"[a-zA-Z0-9_]*"?(?:\s*:)?(?:\s*"[a-zA-Z0-9_]*"?)?)?$/;

for (const t of tests) {
  console.log(JSON.stringify(t), "=>", regex.test(t));
}
