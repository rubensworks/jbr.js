import { hostname } from 'node:os';
import type Dockerode from 'dockerode';
import * as fs from 'fs-extra';
import { DockerContainerHandler } from './DockerContainerHandler';
import type { DockerResourceConstraints } from './DockerResourceConstraints';

/**
 * Conveniently create a Docker container.
 */
export class DockerContainerCreator {
  public static readonly LABEL_EXPERIMENT = 'jbr.experiment';
  public static readonly LABEL_PROCESS = 'jbr.process';

  private readonly dockerode: Dockerode;
  private readonly labels: Record<string, string>;

  /**
   * @param dockerode A Dockerode instance.
   * @param experimentPath The path of the experiment, with which created containers are labeled.
   */
  public constructor(dockerode: Dockerode, experimentPath?: string) {
    this.dockerode = dockerode;
    this.labels = experimentPath ?
        {
          [DockerContainerCreator.LABEL_EXPERIMENT]: experimentPath,
          [DockerContainerCreator.LABEL_PROCESS]: DockerContainerCreator.getProcessId(),
        } :
        {};
  }

  /**
   * The identifier of the current process, as its host and PID.
   */
  public static getProcessId(): string {
    return `${hostname()}:${process.pid}`;
  }

  /**
   * Start a container.
   * @param options Container options
   */
  public async start(options: IDockerContainerCreatorArgs): Promise<DockerContainerHandler> {
    // Initialize Docker container
    const container = await this.dockerode.createContainer({
      name: options.containerName,
      Hostname: options.containerName,
      Image: options.imageName,
      Labels: this.labels,
      Tty: true,
      Cmd: options.cmdArgs,
      Env: options.env,
      AttachStdout: true,
      AttachStderr: true,
      HostConfig: {
        ...options.hostConfig,
        ...options.resourceConstraints?.toHostConfig(),
      },
    });

    // Attach output of container
    const out = await container.attach({
      stream: true,
      stdout: true,
      stderr: true,
    });

    // Create container handler
    const containerHandler = new DockerContainerHandler(container, out, options.statsFilePath);

    // Write output to logs
    if (options.logFilePath) {
      out.pipe(fs.createWriteStream(options.logFilePath, 'utf8'));
    } else {
      out.resume();
    }

    // Start container, and remove it if that fails, as it would otherwise keep its name
    try {
      await container.start();
    } catch (error: unknown) {
      try {
        await container.remove({ force: true, v: true });
      } catch {
        // Ignore errors
      }
      throw error;
    }

    return containerHandler;
  }

  /**
   * Remove a container
   * @param name A container name
   */
  public async remove(name: string): Promise<void> {
    const container = this.dockerode.getContainer(name);
    if (container) {
      try {
        await container.remove({ force: true, v: true });
      } catch {
        // Ignore errors
      }
    }
  }

  /**
   * Remove the containers of this experiment that an earlier jbr process on this host created and left behind,
   * for example because it crashed, as they can hold ports and names that this process needs.
   * Containers of jbr processes that still run are kept.
   * @return The number of removed containers.
   */
  public async removeLeftovers(): Promise<number> {
    const experimentPath = this.labels[DockerContainerCreator.LABEL_EXPERIMENT];
    if (!experimentPath) {
      return 0;
    }
    let containers: Dockerode.ContainerInfo[];
    try {
      containers = await this.dockerode.listContainers({
        all: true,
        filters: { label: [ `${DockerContainerCreator.LABEL_EXPERIMENT}=${experimentPath}` ]},
      });
    } catch {
      // Experiments without Docker may run without a Docker daemon
      return 0;
    }
    let removed = 0;
    for (const container of containers) {
      if (DockerContainerCreator.isLeftover(container.Labels[DockerContainerCreator.LABEL_PROCESS])) {
        try {
          await this.dockerode.getContainer(container.Id).remove({ force: true, v: true });
          removed++;
        } catch {
          // Ignore errors
        }
      }
    }
    return removed;
  }

  /**
   * If the process that created a container is gone.
   * @param processId The identifier of the process, as created by {@link DockerContainerCreator#getProcessId}.
   */
  public static isLeftover(processId?: string): boolean {
    const [ host, pid ] = processId?.split(/:(?=\d+$)/u) ?? [];
    if (host !== hostname() || !pid || Number(pid) === process.pid) {
      return false;
    }
    try {
      process.kill(Number(pid), 0);
      return false;
    } catch (error: unknown) {
      // EPERM means that the process exists, but belongs to another user
      return (<NodeJS.ErrnoException> error).code === 'ESRCH';
    }
  }
}

export interface IDockerContainerCreatorArgs {
  containerName?: string;
  imageName: string;
  cmdArgs?: string[];
  /**
   * Environment variables, in the form 'KEY=value'.
   */
  env?: string[];
  resourceConstraints?: DockerResourceConstraints;
  hostConfig?: Dockerode.HostConfig;
  logFilePath?: string;
  statsFilePath?: string;
}
