import config from '../desktop/src-tauri/tauri.conf.json' with { type: 'json' };

export function workflowVersion(env) {
  if (env.GITHUB_ACTIONS !== 'true') return null;
  const component = (value, name) => {
    if (!/^[1-9]\d*$/.test(value || '') || Number(value) > 65535) {
      throw new Error(`Invalid ${name}; cannot generate a desktop version.`);
    }
    return Number(value);
  };
  const run = component(env.GITHUB_RUN_NUMBER, 'GITHUB_RUN_NUMBER');
  const attempt = component(env.GITHUB_RUN_ATTEMPT, 'GITHUB_RUN_ATTEMPT');
  const major = config.version.split('.')[0];
  return `${major}.${run}.${attempt}`;
}
