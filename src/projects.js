import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const defaultProject = { id: 'default', name: 'Dự án mặc định', createdAt: null };
const projectId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export class ProjectStore {
  constructor(directory, namespace) {
    this.file = namespace ? path.join(directory, '.data', namespace, 'projects.json') : path.join(directory, '.data', 'projects.json');
    this.output = namespace ? path.join(directory, 'output', namespace) : path.join(directory, 'output');
    this.pending = Promise.resolve();
  }
  async list() {
    let projects;
    try { projects = JSON.parse(await readFile(this.file, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return [{ ...defaultProject }]; throw new Error('Không đọc được danh sách dự án. Dữ liệu trên máy được giữ nguyên.'); }
    if (!Array.isArray(projects) || projects.some(project => !project || !projectId.test(project.id) || typeof project.name !== 'string' || !project.name.trim() || project.name.length > 80 || !Number.isFinite(Date.parse(project.createdAt))) || new Set(projects.map(project => project.id)).size !== projects.length) {
      throw new Error('Danh sách dự án không hợp lệ. Dữ liệu trên máy được giữ nguyên.');
    }
    return [...projects, { ...defaultProject }];
  }
  async get(id = 'default') {
    if (id !== 'default' && (typeof id !== 'string' || !projectId.test(id))) throw new Error('Mã dự án không hợp lệ.');
    const project = (await this.list()).find(project => project.id === id);
    if (!project) throw Object.assign(new Error('Không tìm thấy dự án.'), { code: 'ENOENT' });
    return { ...project, directory: id === 'default' ? this.output : path.join(this.output, id) };
  }
  async writeProjects(projects) {
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    await mkdir(path.dirname(this.file), { recursive: true });
    try {
      await writeFile(temporary, JSON.stringify(projects, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      await rename(temporary, this.file);
    } finally { await rm(temporary, { force: true }); }
  }
  create(name, productId) {
    const result = this.pending.then(async () => {
      if (typeof name !== 'string' || !name.trim() || name.length > 80) throw new Error('Tên dự án từ 1 đến 80 ký tự.');
      const projects = (await this.list()).filter(project => project.id !== 'default');
      const project = { id: randomUUID(), name: name.trim(), createdAt: new Date().toISOString(), ...(productId && { productId }) };
      await this.writeProjects([project, ...projects]);
      return project;
    });
    this.pending = result.catch(() => {});
    return result;
  }
  remove(id) {
    const result = this.pending.then(async () => {
      if (id === 'default') throw new Error('Dự án mặc định được giữ lại. Bạn có thể chọn và xóa các ảnh bên trong.');
      const project = await this.get(id);
      const projects = (await this.list()).filter(project => project.id !== 'default' && project.id !== id);
      const output = path.resolve(this.output), target = path.resolve(project.directory);
      if (path.dirname(target) !== output || path.basename(target) !== id) throw new Error('Đường dẫn dự án không hợp lệ.');
      const info = await lstat(target).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
      if (info && (info.isSymbolicLink() || !info.isDirectory() || path.relative(output, await realpath(target)) !== id)) throw new Error('Thư mục dự án không hợp lệ hoặc là liên kết. Không xóa dữ liệu.');
      if (info) await rm(target, { recursive: true });
      try { await this.writeProjects(projects); }
      catch { throw new Error('Ảnh đã được xóa nhưng chưa cập nhật được danh sách dự án. Hãy thử xóa dự án lại.'); }
      return { id: project.id, name: project.name };
    });
    this.pending = result.catch(() => {});
    return result;
  }
}
