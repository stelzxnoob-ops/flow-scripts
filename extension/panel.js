const URL_ = 'http://localhost:3030/?panel=1';
async function go() {
  try { await fetch('http://localhost:3030/api/state'); document.getElementById('msg').style.display = 'none';
    const f = document.getElementById('f'); if (!f.src) f.src = URL_; f.style.display = 'block'; }
  catch { document.getElementById('f').style.display = 'none'; document.getElementById('msg').style.display = 'block'; }
}
document.getElementById('r').onclick = go; go();
