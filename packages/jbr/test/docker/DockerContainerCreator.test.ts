import { hostname } from 'node:os';
import type * as Dockerode from 'dockerode';
import * as fs from 'fs-extra';
import { DockerContainerCreator } from '../../lib/docker/DockerContainerCreator';
import { DockerContainerHandler } from '../../lib/docker/DockerContainerHandler';

jest.mock<any>('fs-extra', () => ({
  createWriteStream: jest.fn(),
}));

describe('DockerContainerCreator', () => {
  let container: any;
  let dockerode: Dockerode;
  let creator: DockerContainerCreator;
  beforeEach(() => {
    container = {
      attach: jest.fn(() => ({ pipe: jest.fn(), on: jest.fn(), resume: jest.fn() })),
      start: jest.fn(),
      kill: jest.fn(),
      remove: jest.fn(),
    };
    dockerode = <any> {
      createContainer: jest.fn(() => container),
      getContainer: jest.fn(() => container),
      listContainers: jest.fn(async() => []),
    };
    creator = new DockerContainerCreator(dockerode);
  });

  describe('start', () => {
    it('creates a container via the proper steps', async() => {
      const handler = await creator.start({
        imageName: 'IMAGE',
        resourceConstraints: {
          toHostConfig: () => ({ Memory: 123 }),
        },
        hostConfig: {
          Binds: [
            `a:b`,
          ],
        },
        logFilePath: 'LOGPATH',
        statsFilePath: 'STATSPATH',
      });
      expect(handler).toBeInstanceOf(DockerContainerHandler);
      expect(handler.container).toBe(container);
      expect(handler.statsFilePath).toBe('STATSPATH');

      expect(dockerode.createContainer).toHaveBeenCalledWith({
        Image: 'IMAGE',
        Labels: {},
        Tty: true,
        AttachStdout: true,
        AttachStderr: true,
        HostConfig: {
          Binds: [
            `a:b`,
          ],
          Memory: 123,
        },
      });
      expect(container.attach).toHaveBeenCalledWith({
        stream: true,
        stdout: true,
        stderr: true,
      });

      expect(fs.createWriteStream).toHaveBeenCalledWith('LOGPATH', 'utf8');
      expect(container.start).toHaveBeenCalledWith();
      expect(container.kill).not.toHaveBeenCalled();
      expect(container.remove).not.toHaveBeenCalled();
    });

    it('creates a container with environment variables', async() => {
      await creator.start({
        imageName: 'IMAGE',
        cmdArgs: [ 'a', 'b' ],
        env: [ 'KEY=value', 'OTHER=x' ],
      });

      expect(dockerode.createContainer).toHaveBeenCalledWith({
        Image: 'IMAGE',
        Labels: {},
        Tty: true,
        Cmd: [ 'a', 'b' ],
        Env: [ 'KEY=value', 'OTHER=x' ],
        AttachStdout: true,
        AttachStderr: true,
        HostConfig: {},
      });
    });

    it('creates a container via the proper steps optional fields', async() => {
      const handler = await creator.start({
        imageName: 'IMAGE',
      });
      expect(handler).toBeInstanceOf(DockerContainerHandler);
      expect(handler.container).toBe(container);
      expect(handler.statsFilePath).toBeUndefined();

      expect(dockerode.createContainer).toHaveBeenCalledWith({
        Image: 'IMAGE',
        Labels: {},
        Tty: true,
        AttachStdout: true,
        AttachStderr: true,
        HostConfig: {},
      });
      expect(container.attach).toHaveBeenCalledWith({
        stream: true,
        stdout: true,
        stderr: true,
      });

      expect(fs.createWriteStream).toHaveBeenCalledWith('LOGPATH', 'utf8');
      expect(container.start).toHaveBeenCalledWith();
      expect(container.kill).not.toHaveBeenCalled();
      expect(container.remove).not.toHaveBeenCalled();
    });
  });

  describe('start failing', () => {
    it('removes the container and rethrows', async() => {
      jest.spyOn(container, 'start').mockRejectedValue(new Error('port is already allocated'));

      await expect(creator.start({ imageName: 'IMAGE' })).rejects.toThrow('port is already allocated');

      expect(container.remove).toHaveBeenCalledWith({ force: true, v: true });
    });

    it('rethrows if the container cannot be removed', async() => {
      jest.spyOn(container, 'start').mockRejectedValue(new Error('port is already allocated'));
      jest.spyOn(container, 'remove').mockRejectedValue(new Error('remove container error'));

      await expect(creator.start({ imageName: 'IMAGE' })).rejects.toThrow('port is already allocated');
    });
  });

  describe('remove', () => {
    it('removes a container', async() => {
      await creator.remove('C1');

      expect(dockerode.getContainer).toHaveBeenCalledWith('C1');
      expect(container.remove).toHaveBeenCalledWith({ force: true, v: true });
    });

    it('does nothing for a non-existing container', async() => {
      jest.spyOn(dockerode, 'getContainer').mockImplementation();

      await creator.remove('C1');

      expect(dockerode.getContainer).toHaveBeenCalledWith('C1');
      expect(container.remove).not.toHaveBeenCalled();
    });

    it('does nothing for a erroring container removal', async() => {
      jest.spyOn(container, 'remove').mockRejectedValue(new Error('remove container error'));

      await creator.remove('C1');

      expect(dockerode.getContainer).toHaveBeenCalledWith('C1');
      expect(container.remove).toHaveBeenCalledWith({ force: true, v: true });
    });
  });

  describe('with an experiment path', () => {
    const processId = `${hostname()}:${process.pid}`;
    beforeEach(() => {
      creator = new DockerContainerCreator(dockerode, '/EXP');
      jest.spyOn(process, 'kill').mockImplementation((pid: number) => {
        if (pid === 1_000_001) {
          throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
        }
        if (pid === 1_000_002) {
          throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
        }
        return true;
      });
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('labels created containers with the experiment and process', async() => {
      await creator.start({ imageName: 'IMAGE' });

      expect(dockerode.createContainer).toHaveBeenCalledWith(expect.objectContaining({
        Labels: { 'jbr.experiment': '/EXP', 'jbr.process': processId },
      }));
    });

    it('removes only containers of processes on this host that are gone', async() => {
      jest.spyOn(dockerode, 'listContainers').mockResolvedValue(<any> [
        { Id: 'DEAD', Labels: { 'jbr.process': `${hostname()}:1000001` }},
        { Id: 'OTHER-USER', Labels: { 'jbr.process': `${hostname()}:1000002` }},
        { Id: 'ALIVE', Labels: { 'jbr.process': `${hostname()}:1000003` }},
        { Id: 'SELF', Labels: { 'jbr.process': processId }},
        { Id: 'OTHER-HOST', Labels: { 'jbr.process': 'other-host:1000001' }},
        { Id: 'UNLABELED', Labels: {}},
      ]);

      await expect(creator.removeLeftovers()).resolves.toBe(1);

      expect(dockerode.listContainers).toHaveBeenCalledWith({
        all: true,
        filters: { label: [ 'jbr.experiment=/EXP' ]},
      });
      expect(dockerode.getContainer).toHaveBeenCalledTimes(1);
      expect(dockerode.getContainer).toHaveBeenCalledWith('DEAD');
      expect(container.remove).toHaveBeenCalledWith({ force: true, v: true });
    });

    it('does not count containers that fail to be removed', async() => {
      jest.spyOn(dockerode, 'listContainers').mockResolvedValue(<any> [
        { Id: 'DEAD', Labels: { 'jbr.process': `${hostname()}:1000001` }},
      ]);
      jest.spyOn(container, 'remove').mockRejectedValue(new Error('remove container error'));

      await expect(creator.removeLeftovers()).resolves.toBe(0);
    });

    it('removes nothing without a Docker daemon', async() => {
      jest.spyOn(dockerode, 'listContainers').mockRejectedValue(new Error('connect ENOENT'));

      await expect(creator.removeLeftovers()).resolves.toBe(0);
    });
  });

  describe('without an experiment path', () => {
    it('removes no containers', async() => {
      await expect(creator.removeLeftovers()).resolves.toBe(0);

      expect(dockerode.listContainers).not.toHaveBeenCalled();
    });
  });
});
