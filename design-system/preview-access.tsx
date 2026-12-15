import { Access, Bootstrap } from "./access.js";
import type { Directory, Commit } from "./access.js";
const address = (n: number) => "0x" + n.toString().repeat(40);
export const sample: Directory = {
  name: "Forma Studio",
  active: true,
  revision: 1,
  members: [
    {
      address: address(1),
      name: "Jeroen Maas",
      roles: ["admin", "reviewer", "payments"],
    },
    { address: address(2), name: "Alice Chen", roles: ["contributor"] },
    { address: address(3), name: "Noor Kim", roles: ["contributor"] },
    {
      address: address(4),
      name: "Iris Lane",
      roles: ["contributor", "reviewer"],
    },
    { address: address(5), name: "Ben Hayes", roles: ["contributor"] },
    { address: address(6), name: "Ravi Jain", roles: ["contributor"] },
  ],
};
export function PreviewAccess({
  directory,
  commit,
}: {
  directory: Directory | null;
  commit: Commit;
}) {
  return directory ? (
    <Access
      example
      directory={directory}
      commit={commit}
      me={directory.members.find((m) => m.roles.includes("admin"))!.address}
    />
  ) : (
    <Bootstrap me={address(1)} commit={commit} />
  );
}
