const js = 'var url = "https://example.com/test";';
const safe = js.replace(/\/\//g, '\\x2F\\x2F');
console.log('Original:', js);
console.log('Safe text:', safe);
eval(safe);
console.log('Evaluated url:', url);
console.log('Matches original?', url === "https://example.com/test");
