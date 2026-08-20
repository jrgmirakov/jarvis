const rect = document.getElementById('rect');
let start = null;

function draw(a, b) {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const w = Math.abs(a.x - b.x);
  const h = Math.abs(a.y - b.y);
  rect.style.left = x + 'px';
  rect.style.top = y + 'px';
  rect.style.width = w + 'px';
  rect.style.height = h + 'px';
  rect.style.display = 'block';
}

window.jarvisCapture.onStart(({ x, y }) => {
  start = { x, y };
  draw(start, start);
});

window.jarvisCapture.onUpdate(({ x, y }) => {
  if (!start) return;
  draw(start, { x, y });
});
