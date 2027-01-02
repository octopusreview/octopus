/** True when GitHub's `author_association` says the person is tied to the repository. */
export function isRepoAssociated(association: string | null | undefined): boolean {
  return association === "OWNER" || association === "MEMBER" || association === "COLLABORATOR";
}
