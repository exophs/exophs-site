// Shown by middleware.js when someone opens a text file.
const code = document.querySelector('#code code');
let text = '';

async function show() {
    const r = await fetch(`${location.pathname}?raw=1`);
    if (!r.ok) throw new Error(r.status);
    text = await r.text();
    const lines = text.replace(/\n$/, '').split('\n').length;
    document.getElementById('lines').textContent = Array.from({ length: lines }, (_, i) => i + 1).join('\n');

    const language = location.pathname.split('.').pop().toLowerCase();
    if (window.hljs?.getLanguage(language) && text.length < 500000) {
        code.innerHTML = hljs.highlight(text, { language, ignoreIllegals: true }).value; // hljs escapes the text
    } else {
        code.textContent = text;
    }
}

document.getElementById('copy').onclick = async e => {
    const button = e.target;
    try {
        await navigator.clipboard.writeText(text);
        button.textContent = 'copied';
    } catch {
        button.textContent = 'copy failed';
    }
    setTimeout(() => { button.textContent = 'copy'; }, 1200);
};

document.getElementById('wrap').onclick = e => {
    e.target.setAttribute('aria-pressed', document.body.classList.toggle('wrap'));
};

show().catch(() => { code.textContent = 'could not load this file.'; });
