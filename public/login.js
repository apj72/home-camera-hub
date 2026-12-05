document.querySelector('#network-login').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button');
  const message = document.querySelector('#login-message');
  button.disabled = true; button.textContent = 'Signing in…'; message.textContent = '';
  try {
    const response = await fetch('/api/login', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: form.elements.code.value }) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Sign-in failed. Please try again.');
    form.elements.code.value = '';
    location.replace('/');
  } catch (error) { message.textContent = error.message; button.disabled = false; button.textContent = 'Sign in'; }
});
