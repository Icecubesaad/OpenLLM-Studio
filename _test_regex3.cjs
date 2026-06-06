const str = '{"path": "C:\\\\Users\\\\foo\\\\index.js';
const stringBody = `((?:[^"\\\\]|\\\\.)*)`;
const pathMatch = str.match(new RegExp(`"path"\\s*:\\s*"${stringBody}`));
console.log('Partial Path Match:', pathMatch);

const fullStr = '{"path": "C:\\\\Users\\\\foo\\\\index.js", "content": "hello"}';
const fullPathMatch = fullStr.match(new RegExp(`"path"\\s*:\\s*"${stringBody}`));
console.log('Full Path Match:', fullPathMatch);
