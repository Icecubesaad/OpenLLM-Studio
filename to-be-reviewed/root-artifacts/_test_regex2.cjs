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
  "{\"note\"",
  "{\"note\": \"hi\"",
  "{\"name\": \"write_file\", ",
];

const regex = /^\{\s*(?:"[a-zA-Z0-9_]*"?(?:\s*:\s*)?(?:"[a-zA-Z0-9_]*"?)?)?$/;

for (const t of tests) {
  console.log(JSON.stringify(t), "=>", regex.test(t));
}
