import { useEffect, useMemo } from 'react';

import { useAuth } from '@/contexts/AuthContext';
import { groupSessions } from '@/features/cc-agent/lib/projectGrouping';
import { useCCSessions } from '@/hooks/useCCSessions';

import {
  bootstrapSkillhub,
  setSkillhubDataOwner,
  syncProjects,
  type SkillhubProject,
} from './useSkillhub';
import { projectHash } from '../lib/projectHash';

export function useSkillhubProjectBootstrap(): void {
  const { dataOwnerId } = useAuth();
  const { sessions, isLoading: sessionsLoading } = useCCSessions();
  const projects = useMemo<SkillhubProject[] | null>(() => {
    if (sessionsLoading) return null;
    return groupSessions(sessions).projects.map((project) => ({
      projectRoot: project.workingDir,
      hash: projectHash(project.workingDir),
      displayName: project.displayName,
    }));
  }, [sessions, sessionsLoading]);

  useEffect(() => {
    setSkillhubDataOwner(dataOwnerId);
    if (dataOwnerId === null || projects === null) return;
    syncProjects(projects);
    bootstrapSkillhub();
  }, [dataOwnerId, projects]);
}
